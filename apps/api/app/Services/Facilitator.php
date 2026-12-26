<?php

namespace App\Services;

use Illuminate\Support\Str;

/**
 * The AI facilitator's three features. Each returns a list of canvas operations
 * that the sync server applies as one CRDT transaction:
 *   ['op' => 'create', 'ref' => 'n1', 'object' => [...]]   (ref lets connectors point at new shapes)
 *   ['op' => 'update', 'id' => '...', 'fields' => [...]]
 * The model only decides the content (themes, nodes, summary); the layout is computed here,
 * so the result always lands as clean, editable shapes.
 */
class Facilitator
{
    /** Set when the AI provider failed and the built-in fallback was used instead. */
    public ?string $note = null;

    public function __construct(private Llm $llm) {}

    /** Ask the model; if it is not set up or fails (no credits, timeout), use the fallback. */
    private function ask(string $system, string $user, callable $fallback): array
    {
        if ($this->llm->enabled()) {
            try {
                return $this->llm->json($system, $user);
            } catch (\Throwable $e) {
                // Say why (status code and the provider's own message), never the key.
                $this->note = 'AI provider unavailable, used the built-in fallback: '.Str::limit(preg_replace('/\s+/', ' ', $e->getMessage()), 150);
                report($e);
            }
        }

        return $fallback();
    }

    /** (a) Cluster selected sticky notes into labelled themes. */
    public function cluster(array $notes): array
    {
        $notes = array_values(array_filter($notes, fn ($o) => ($o['type'] ?? '') === 'sticky'));
        if (count($notes) < 2) {
            throw new \InvalidArgumentException('Select at least 2 sticky notes to cluster.');
        }

        $themes = $this->ask(
            'You group workshop sticky notes into 2 to 6 themes. Return {"themes":[{"label":"short theme name","note_ids":["id",...]}]}. Every note id must appear in exactly one theme.',
            json_encode(array_map(fn ($n) => ['id' => $n['id'], 'text' => $n['text'] ?? ''], $notes)),
            fn () => ['themes' => $this->keywordThemes($notes)],
        )['themes'] ?? [];

        // Any note the model forgot goes into "Other"
        $seen = collect($themes)->pluck('note_ids')->flatten()->all();
        $left = array_values(array_diff(array_column($notes, 'id'), $seen));
        if ($left) {
            $themes[] = ['label' => 'Other', 'note_ids' => $left];
        }

        $byId = collect($notes)->keyBy('id');
        $x0 = min(array_column($notes, 'x'));
        $y0 = min(array_column($notes, 'y'));
        $ops = [];
        $col = 0;
        foreach ($themes as $i => $theme) {
            $ids = array_values(array_filter($theme['note_ids'] ?? [], fn ($id) => $byId->has($id)));
            if (! $ids) {
                continue;
            }
            $perRow = 3;
            $rows = (int) ceil(count($ids) / $perRow);
            $fw = 40 + min(count($ids), $perRow) * 220;
            $fh = 90 + $rows * 220;
            $fx = $x0 + $col;
            $ops[] = ['op' => 'create', 'ref' => "theme{$i}", 'object' => [
                'type' => 'frame', 'x' => $fx, 'y' => $y0, 'w' => $fw, 'h' => $fh,
                'text' => Str::limit($theme['label'] ?? 'Theme', 60), 'color' => '#f1f5f9',
            ]];
            foreach ($ids as $k => $id) {
                $ops[] = ['op' => 'update', 'id' => $id, 'fields' => [
                    'x' => $fx + 20 + ($k % $perRow) * 220,
                    'y' => $y0 + 70 + intdiv($k, $perRow) * 220,
                ]];
            }
            $col += $fw + 60;
        }

        return $ops;
    }

    /** (b) Turn a text prompt into a diagram of shapes and connectors. */
    public function diagram(string $prompt, float $x, float $y): array
    {
        $g = $this->ask(
            'You turn a request into a simple architecture or flow diagram. Return {"nodes":[{"id":"short_id","label":"text","kind":"service|database|user|queue|external"}],"edges":[{"from":"id","to":"id","label":"optional"}]}. Use 3 to 12 nodes.',
            $prompt,
            fn () => $this->chainGraph($prompt),
        );

        $nodes = array_slice($g['nodes'] ?? [], 0, 20);
        $edges = $g['edges'] ?? [];
        $ids = array_column($nodes, 'id');

        // Layered layout: a node's column is its longest distance from a node with no incoming edge.
        $level = array_fill_keys($ids, 0);
        for ($pass = 0; $pass < count($nodes); $pass++) {
            foreach ($edges as $e) {
                if (isset($level[$e['from'] ?? null], $level[$e['to'] ?? null]) && $level[$e['to']] < $level[$e['from']] + 1 && $level[$e['from']] < 12) {
                    $level[$e['to']] = $level[$e['from']] + 1;
                }
            }
        }
        $rowInLevel = [];
        $ops = [];
        foreach ($nodes as $n) {
            $l = $level[$n['id']];
            $r = $rowInLevel[$l] = ($rowInLevel[$l] ?? -1) + 1;
            $round = in_array($n['kind'] ?? '', ['user', 'database', 'external'], true);
            $ops[] = ['op' => 'create', 'ref' => 'n_'.$n['id'], 'object' => [
                'type' => $round ? 'ellipse' : 'rect',
                'x' => $x + $l * 280, 'y' => $y + $r * 160, 'w' => 200, 'h' => 90,
                'text' => Str::limit($n['label'] ?? $n['id'], 60),
                'color' => match ($n['kind'] ?? '') { 'database' => '#fde68a', 'user' => '#bbf7d0', 'queue' => '#fecaca', 'external' => '#e9d5ff', default => '#bfdbfe' },
            ]];
        }
        foreach ($edges as $e) {
            if (in_array($e['from'] ?? null, $ids, true) && in_array($e['to'] ?? null, $ids, true)) {
                $ops[] = ['op' => 'create', 'object' => [
                    'type' => 'connector', 'fromRef' => 'n_'.$e['from'], 'toRef' => 'n_'.$e['to'],
                    'x' => 0, 'y' => 0, 'w' => 0, 'h' => 0, 'text' => Str::limit($e['label'] ?? '', 40),
                ]];
            }
        }

        return $ops;
    }

    /** (c) Summarise the board with action items. */
    public function summary(array $objects, float $x, float $y): array
    {
        $texts = collect($objects)->filter(fn ($o) => trim($o['text'] ?? '') !== '' && ($o['type'] ?? '') !== 'connector')
            ->map(fn ($o) => ['type' => $o['type'], 'text' => $o['text']])->values()->take(400)->all();
        if (! $texts) {
            throw new \InvalidArgumentException('The board has no text to summarise yet.');
        }

        $s = $this->ask(
            'You summarise a team whiteboard. Return {"summary":"3 to 6 sentences","action_items":["short action", ...]} with up to 8 action items.',
            json_encode($texts),
            fn () => [
                'summary' => count($texts).' items on the board. Main topics: '.implode(', ', array_slice(array_map(fn ($t) => Str::limit($t['text'], 30), $texts), 0, 5)).'.',
                'action_items' => array_slice(array_map(fn ($t) => 'Follow up: '.Str::limit($t['text'], 40), $texts), 0, 3),
            ],
        );

        $items = array_slice($s['action_items'] ?? [], 0, 8);
        $ops = [
            ['op' => 'create', 'object' => ['type' => 'frame', 'x' => $x, 'y' => $y, 'w' => 720, 'h' => 330 + ceil(max(count($items), 1) / 3) * 200, 'text' => 'Board summary', 'color' => '#f8fafc']],
            ['op' => 'create', 'object' => ['type' => 'text', 'x' => $x + 20, 'y' => $y + 60, 'w' => 680, 'h' => 220, 'text' => $s['summary'] ?? '']],
        ];
        foreach ($items as $i => $item) {
            $ops[] = ['op' => 'create', 'object' => [
                'type' => 'sticky', 'x' => $x + 20 + ($i % 3) * 230, 'y' => $y + 300 + intdiv($i, 3) * 200,
                'w' => 200, 'h' => 180, 'text' => 'Action: '.Str::limit($item, 120), 'color' => '#fef08a',
            ]];
        }

        return $ops;
    }

    // ----- fallbacks used when no LLM key is set -----

    private function keywordThemes(array $notes): array
    {
        $stop = array_flip(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'is', 'are', 'we', 'our', 'it', 'too', 'not', 'with', 'be', 'was', 'more', 'need', 'should']);
        $words = [];
        foreach ($notes as $n) {
            foreach (array_unique(str_word_count(strtolower($n['text'] ?? ''), 1)) as $w) {
                if (strlen($w) > 2 && ! isset($stop[$w])) {
                    $words[$w][] = $n['id'];
                }
            }
        }
        uasort($words, fn ($a, $b) => count($b) <=> count($a));
        $themes = [];
        $used = [];
        foreach ($words as $w => $ids) {
            $ids = array_values(array_diff($ids, $used));
            if (count($ids) >= 2 && count($themes) < 5) {
                $themes[] = ['label' => ucfirst($w), 'note_ids' => $ids];
                $used = array_merge($used, $ids);
            }
        }

        return $themes;
    }

    private function chainGraph(string $prompt): array
    {
        $parts = preg_split('/\s*(->|→|,|\bthen\b|\bto\b)\s*/i', $prompt);
        $parts = array_values(array_filter(array_map('trim', $parts)));
        $nodes = [];
        $edges = [];
        foreach (array_slice($parts, 0, 8) as $i => $p) {
            $nodes[] = ['id' => "s{$i}", 'label' => $p, 'kind' => 'service'];
            if ($i > 0) {
                $edges[] = ['from' => 's'.($i - 1), 'to' => "s{$i}"];
            }
        }

        return ['nodes' => $nodes, 'edges' => $edges];
    }
}
