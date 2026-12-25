<?php

namespace App\Services;

use App\Models\Board;
use App\Support\Clock;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * The board's CRDT, on the server.
 *
 * State: a map of objects; each object is a map of fields; each field remembers the timestamp
 * of the write that set it (a last-writer-wins register per field). Deleting an object sets the
 * field "_del" to true, so a delete and a concurrent edit are ordered by timestamp too.
 *
 * Merging is commutative and idempotent: applying the same set of writes in any order, any
 * number of times, gives the same state. That is what lets browsers edit offline and merge later.
 *
 * Every accepted write is appended to board_ops with an increasing sequence number per board;
 * browsers poll "give me the writes after seq N".
 */
class BoardDoc
{
    public const TYPES = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame'];
    private const NUMBERS = ['x', 'y', 'w', 'h', 'z', 'rotation', 'fontSize'];
    private const STRINGS = ['type' => 16, 'text' => 5000, 'color' => 32, 'from' => 64, 'to' => 64, 'aiJob' => 40];
    private const OTHER = ['createdBy', '_del'];

    public static function cleanValue(string $field, mixed $v): array
    {
        if (in_array($field, self::NUMBERS, true)) {
            return is_numeric($v) && is_finite((float) $v) ? [true, $v + 0] : [false, null];
        }
        if (isset(self::STRINGS[$field])) {
            if ($field === 'type' && ! in_array($v, self::TYPES, true)) {
                return [false, null];
            }

            return [true, mb_substr((string) ($v ?? ''), 0, self::STRINGS[$field])];
        }
        if ($field === '_del') {
            return [true, (bool) $v];
        }
        if ($field === 'createdBy') {
            return [true, is_numeric($v) ? (int) $v : null];
        }

        return [false, null];
    }

    /**
     * Merge a batch of writes [{o, f, v, t}] into the board. Returns the accepted writes.
     * The board row is locked for the transaction, so sequence numbers are in commit order
     * and a poller can never skip a write.
     */
    public function apply(string $boardId, array $ops, string $clientId): array
    {
        return DB::transaction(function () use ($boardId, $ops, $clientId) {
            DB::table('boards')->where('id', $boardId)->lockForUpdate()->first();
            $ids = array_values(array_unique(array_column($ops, 'o')));
            $rows = DB::table('board_objects')->where('board_id', $boardId)->whereIn('object_id', $ids)->get()->keyBy('object_id');
            $state = [];
            foreach ($rows as $id => $r) {
                $state[$id] = ['data' => json_decode($r->data, true), 'clocks' => json_decode($r->clocks, true)];
            }

            $accepted = [];
            foreach ($ops as $op) {
                $o = $op['o']; $f = $op['f']; $t = $op['t'];
                $state[$o] ??= ['data' => [], 'clocks' => []];
                $cur = $state[$o]['clocks'][$f] ?? null;
                if ($cur === null || strcmp($t, $cur) > 0) {
                    $state[$o]['data'][$f] = $op['v'];
                    $state[$o]['clocks'][$f] = $t;
                    $accepted[] = $op;
                }
            }
            if (! $accepted) {
                return [];
            }

            foreach (array_chunk($accepted, 500) as $chunk) {
                DB::table('board_ops')->insert(array_map(fn ($op) => [
                    'board_id' => $boardId, 'object_id' => $op['o'], 'field' => $op['f'],
                    'value' => json_encode($op['v']), 'ts' => $op['t'], 'client_id' => $clientId,
                ], $chunk));
            }
            $seq = (int) DB::table('board_ops')->where('board_id', $boardId)->max('seq');
            $touched = array_unique(array_column($accepted, 'o'));
            DB::table('board_objects')->upsert(array_map(fn ($id) => [
                'board_id' => $boardId, 'object_id' => $id,
                'data' => json_encode($state[$id]['data']), 'clocks' => json_encode($state[$id]['clocks']),
                'updated_seq' => $seq,
            ], $touched), ['board_id', 'object_id'], ['data', 'clocks', 'updated_seq']);
            DB::table('boards')->where('id', $boardId)->update(['updated_at' => now()]);

            return $accepted;
        });
    }

    /** Validate writes sent by a browser. Bad ones are dropped, never trusted. */
    public function sanitize(array $raw): array
    {
        $out = [];
        foreach ($raw as $op) {
            if (! is_array($op) || ! isset($op['o'], $op['f'], $op['t']) || ! Clock::valid($op['t'])) {
                continue;
            }
            if (! is_string($op['o']) || ! preg_match('/^[A-Za-z0-9_-]{1,64}$/', $op['o'])) {
                continue;
            }
            [$ok, $v] = self::cleanValue((string) $op['f'], $op['v'] ?? null);
            if ($ok) {
                $out[] = ['o' => $op['o'], 'f' => $op['f'], 'v' => $v, 't' => $op['t']];
            }
        }

        return $out;
    }

    /** Server-made writes (test hooks, AI, restore): timestamps later than what each field has. */
    public function write(string $boardId, array $changes, string $clientId): array
    {
        $clocks = DB::table('board_objects')->where('board_id', $boardId)->whereIn('object_id', array_keys($changes))
            ->pluck('clocks', 'object_id')->map(fn ($c) => json_decode($c, true));
        $ops = [];
        foreach ($changes as $id => $fields) {
            foreach ($fields as $f => $v) {
                [$ok, $v] = self::cleanValue($f, $v);
                if ($ok) {
                    $ops[] = ['o' => $id, 'f' => $f, 'v' => $v, 't' => Clock::next($clocks[$id][$f] ?? null, $clientId)];
                }
            }
        }

        return $this->apply($boardId, $ops, $clientId);
    }

    public function objects(string $boardId, bool $withDeleted = false): array
    {
        $out = [];
        foreach (DB::table('board_objects')->where('board_id', $boardId)->get() as $r) {
            $d = json_decode($r->data, true);
            if (! $withDeleted && ! empty($d['_del'])) {
                continue;
            }
            $out[$r->object_id] = $d;
        }

        return $out;
    }

    /** Full state for a browser opening the board: every field with its timestamp, plus the seq it covers. */
    public function state(string $boardId): array
    {
        // Read the seq first: anything written after it is sent again later, which is harmless.
        $seq = (int) DB::table('board_ops')->where('board_id', $boardId)->max('seq');
        $objects = DB::table('board_objects')->where('board_id', $boardId)->get()
            ->map(fn ($r) => ['id' => $r->object_id, 'data' => json_decode($r->data, true), 'clocks' => json_decode($r->clocks, true)]);

        return ['seq' => $seq, 'objects' => $objects];
    }

    public function opsSince(string $boardId, int $since, string $exceptClient, int $limit = 2000): array
    {
        $min = DB::table('board_ops')->where('board_id', $boardId)->min('seq');
        if ($since > 0 && $min !== null && $since < $min - 1) {
            return ['reset' => true, 'seq' => $since, 'ops' => [], 'more' => false];
        }
        $rows = DB::table('board_ops')->where('board_id', $boardId)->where('seq', '>', $since)
            ->orderBy('seq')->limit($limit)->get(['seq', 'object_id', 'field', 'value', 'ts', 'client_id']);
        $ops = [];
        foreach ($rows as $r) {
            if ($r->client_id !== $exceptClient) {
                $ops[] = ['o' => $r->object_id, 'f' => $r->field, 'v' => json_decode($r->value, true), 't' => $r->ts];
            }
        }

        return ['reset' => false, 'seq' => $rows->isEmpty() ? $since : (int) $rows->last()->seq, 'ops' => $ops, 'more' => $rows->count() === $limit];
    }

    public function create(string $boardId, array $fields, string $clientId): string
    {
        $id = (string) Str::uuid();
        $fields = ['x' => 0, 'y' => 0, 'w' => 0, 'h' => 0, 'text' => '', ...$fields];
        $this->write($boardId, [$id => $fields], $clientId);

        return $id;
    }

    /** Make the live board equal to a saved version, as ordinary writes everyone receives. */
    public function restore(string $boardId, array $version, string $clientId): void
    {
        $live = $this->objects($boardId, true);
        $changes = [];
        foreach ($live as $id => $d) {
            if (! isset($version[$id]) && empty($d['_del'])) {
                $changes[$id] = ['_del' => true];
            }
        }
        foreach ($version as $id => $want) {
            $cur = $live[$id] ?? [];
            $diff = [];
            foreach ($want as $f => $v) {
                if (($cur[$f] ?? null) !== $v) {
                    $diff[$f] = $v;
                }
            }
            if (! empty($cur['_del'])) {
                $diff['_del'] = false;
            }
            if ($diff) {
                $changes[$id] = $diff;
            }
        }
        if ($changes) {
            $this->write($boardId, $changes, $clientId);
        }
    }

    /**
     * Apply an AI result. Returns what is needed to undo exactly this edit later:
     * the objects it created and, for objects it moved, the old and new values.
     */
    public function applyAi(string $boardId, string $jobId, array $ops): array
    {
        $live = $this->objects($boardId);
        $refs = []; $changes = []; $created = []; $previous = []; $applied = [];
        foreach ($ops as $op) {
            if ($op['op'] === 'create') {
                $o = [...$op['object'], 'aiJob' => $jobId];
                $id = (string) Str::uuid();
                if (isset($op['ref'])) {
                    $refs[$op['ref']] = $id;
                }
                if (($o['type'] ?? '') === 'connector') {
                    $o['from'] = $refs[$o['fromRef'] ?? ''] ?? ($o['from'] ?? null);
                    $o['to'] = $refs[$o['toRef'] ?? ''] ?? ($o['to'] ?? null);
                }
                unset($o['fromRef'], $o['toRef']);
                $changes[$id] = $o;
                $created[] = $id;
            } elseif ($op['op'] === 'update' && isset($live[$op['id']])) {
                $changes[$op['id']] = $op['fields'];
                $previous[$op['id']] = array_intersect_key($live[$op['id']], $op['fields']);
                $applied[$op['id']] = $op['fields'];
            }
        }
        $this->write($boardId, $changes, 'ai');

        return ['created' => $created, 'previous' => $previous, 'applied' => $applied];
    }

    /** Undo an AI edit for everyone. Fields someone changed after the AI ran are left alone. */
    public function undoAi(string $boardId, array $result): void
    {
        $live = $this->objects($boardId);
        $changes = [];
        foreach ($result['created'] ?? [] as $id) {
            if (isset($live[$id])) {
                $changes[$id] = ['_del' => true];
            }
        }
        foreach ($result['previous'] ?? [] as $id => $fields) {
            foreach ($fields as $f => $old) {
                if (isset($live[$id]) && ($live[$id][$f] ?? null) == ($result['applied'][$id][$f] ?? null)) {
                    $changes[$id][$f] = $old;
                }
            }
        }
        if ($changes) {
            $this->write($boardId, $changes, 'ai-undo');
        }
    }
}
