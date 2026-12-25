<?php

namespace App\Http\Controllers;

use App\Models\AiJob;
use App\Models\Board;
use App\Services\BoardDoc;
use App\Support\Role;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

/**
 * Realtime without WebSockets (shared hosting runs PHP only): each browser calls /sync
 * about twice a second. One call sends its new writes, its cursor, and gets everything
 * that changed since the last sequence number it has seen.
 */
class SyncController extends Controller
{
    public function __construct(private BoardDoc $doc) {}

    private function access(Request $request, Board $board, string $needed): string
    {
        $role = $board->roleFor($request->user());
        abort_unless($role, 403, 'You do not have access to this board.');
        abort_unless(Role::atLeast($role, $needed), 403, "Needs {$needed} role, you are {$role}.");

        return $role;
    }

    public function state(Request $request, Board $board)
    {
        $this->access($request, $board, Role::VIEWER);

        return $this->doc->state($board->id);
    }

    public function sync(Request $request, Board $board)
    {
        $role = $this->access($request, $board, Role::VIEWER);
        $data = $request->validate([
            'client' => ['required', 'string', 'regex:/^[A-Za-z0-9_-]{4,32}$/'],
            'since' => 'required|integer|min:0',
            'ops' => 'array|max:5000',
            'cursor' => 'nullable|array',
        ]);
        $client = $data['client'];

        $accepted = 0;
        if (! empty($data['ops'])) {
            // Viewers and commenters can watch but never change the board, even with a modified client.
            abort_unless(Role::atLeast($role, Role::EDITOR), 403, 'Your role cannot edit this board.');
            $accepted = count($this->doc->apply($board->id, $this->doc->sanitize($data['ops']), $client));
        }

        return [
            ...$this->doc->opsSince($board->id, (int) $data['since'], $client),
            'accepted' => $accepted,
            'presence' => $this->presence($board->id, $client, $request->user(), $data['cursor'] ?? null),
            'ai' => AiJob::where('board_id', $board->id)->where('updated_at', '>', now()->subMinutes(2))
                ->whereIn('status', ['done', 'undone'])->latest('updated_at')->limit(3)
                ->get(['id', 'type', 'status', 'message', 'result', 'updated_at'])
                ->map(fn ($j) => ['id' => $j->id, 'type' => $j->type, 'status' => $j->status, 'message' => $j->message,
                    'created' => count($j->result['created'] ?? []), 'updated' => count($j->result['previous'] ?? [])]),
        ];
    }

    /** Cursors live in the cache for a few seconds; nothing about them is stored for long. */
    private function presence(string $boardId, string $client, $user, ?array $cursor): array
    {
        $key = "presence:{$boardId}";
        $now = microtime(true);
        $colors = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];

        return Cache::lock("{$key}:lock", 2)->block(1, function () use ($key, $client, $user, $cursor, $now, $colors) {
            $all = array_filter(Cache::get($key, []), fn ($p) => $now - $p['at'] < 8);
            $all[$client] = [
                'client' => $client, 'id' => $user->id, 'name' => $user->name,
                'color' => $colors[$user->id % count($colors)], 'at' => $now,
                'cursor' => $cursor ? ['x' => (float) ($cursor['x'] ?? 0), 'y' => (float) ($cursor['y'] ?? 0)] : null,
            ];
            Cache::put($key, $all, 60);

            return array_values(array_filter($all, fn ($p) => $p['client'] !== $client));
        });
    }

    // ----- test hooks required by the contest (same CRDT as the canvas) -----

    public function objects(Request $request, Board $board)
    {
        $this->access($request, $board, Role::VIEWER);
        $list = [];
        foreach ($this->doc->objects($board->id) as $id => $d) {
            unset($d['_del']);
            $list[] = ['id' => $id, ...$d];
        }

        return ['objects' => $list];
    }

    public function createObject(Request $request, Board $board)
    {
        $this->access($request, $board, Role::EDITOR);
        $data = $request->all();
        abort_unless(in_array($data['type'] ?? null, BoardDoc::TYPES, true), 422, 'type must be one of '.implode(', ', BoardDoc::TYPES));
        $fields = array_intersect_key($data, array_flip(['type', 'x', 'y', 'w', 'h', 'text', 'color', 'from', 'to', 'z', 'rotation', 'fontSize']));
        $id = $this->doc->create($board->id, [...$fields, 'createdBy' => $request->user()->id], 'api-'.$request->user()->id);

        return response()->json(['id' => $id], 201);
    }

    public function updateObject(Request $request, Board $board, string $objectId)
    {
        $this->access($request, $board, Role::EDITOR);
        $live = $this->doc->objects($board->id);
        abort_unless(isset($live[$objectId]), 404, 'Object not found');
        $fields = array_intersect_key($request->all(), array_flip(['x', 'y', 'w', 'h', 'text', 'color', 'from', 'to', 'z', 'rotation', 'fontSize']));
        $this->doc->write($board->id, [$objectId => $fields], 'api-'.$request->user()->id);

        return ['id' => $objectId];
    }

    public function deleteObject(Request $request, Board $board, string $objectId)
    {
        $this->access($request, $board, Role::EDITOR);
        abort_unless(isset($this->doc->objects($board->id)[$objectId]), 404, 'Object not found');
        $this->doc->write($board->id, [$objectId => ['_del' => true]], 'api-'.$request->user()->id);

        return response()->noContent();
    }

    // ----- version history -----

    public function versions(Request $request, Board $board)
    {
        $this->access($request, $board, Role::VIEWER);

        return ['versions' => DB::table('board_versions as v')->leftJoin('users as u', 'u.id', '=', 'v.created_by')
            ->where('v.board_id', $board->id)->orderByDesc('v.id')->limit(50)
            ->get(['v.id', 'v.label', 'v.object_count', 'v.created_at', 'u.name as created_by'])];
    }

    public function saveVersion(Request $request, Board $board)
    {
        $this->access($request, $board, Role::EDITOR);

        return response()->json($this->snapshot($board, $request->input('label'), $request->user()->id), 201);
    }

    public function restore(Request $request, Board $board, int $versionId)
    {
        $this->access($request, $board, Role::EDITOR);
        $v = DB::table('board_versions')->where('id', $versionId)->where('board_id', $board->id)->first();
        abort_unless($v, 404, 'Version not found');
        // Save the current board first, so a restore can always be taken back.
        $this->snapshot($board, "Before restoring #{$versionId}", $request->user()->id);
        $this->doc->restore($board->id, json_decode($v->data, true), 'restore-'.$request->user()->id);

        return ['ok' => true];
    }

    private function snapshot(Board $board, ?string $label, ?int $userId): array
    {
        $objects = $this->doc->objects($board->id);
        $id = DB::table('board_versions')->insertGetId([
            'board_id' => $board->id, 'label' => $label ? mb_substr($label, 0, 120) : null,
            'data' => json_encode($objects), 'object_count' => count($objects), 'created_by' => $userId,
        ]);
        // Compaction: board_objects already holds the merged state, so very old log entries are only
        // needed by browsers that were away for a long time; those reload the full state instead.
        $max = (int) DB::table('board_ops')->where('board_id', $board->id)->max('seq');
        DB::table('board_ops')->where('board_id', $board->id)->where('seq', '<', $max - 50000)->delete();

        return ['id' => $id, 'label' => $label, 'object_count' => count($objects)];
    }
}
