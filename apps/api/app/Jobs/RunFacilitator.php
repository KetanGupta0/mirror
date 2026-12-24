<?php

namespace App\Jobs;

use App\Models\AiJob;
use App\Services\Facilitator;
use App\Services\SyncClient;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Queue\Queueable;
use Throwable;

/**
 * Runs on the queue worker, so the request returns at once and the UI polls progress.
 * The result is applied by the sync server as a normal CRDT transaction (origin "ai"),
 * which every browser receives live and which can be undone.
 */
class RunFacilitator implements ShouldQueue
{
    use Queueable;

    public int $tries = 1;
    public int $timeout = 120;

    public function __construct(public string $jobId) {}

    public function handle(Facilitator $ai, SyncClient $sync): void
    {
        $job = AiJob::findOrFail($this->jobId);
        $job->step(15, 'Reading the board');
        $objects = collect($sync->objects($job->board_id));
        $in = $job->input ?? [];

        $job->step(40, 'Thinking');
        $ops = match ($job->type) {
            'cluster' => $ai->cluster($objects->whereIn('id', $in['object_ids'] ?? [])->values()->all()),
            'diagram' => $ai->diagram($in['prompt'] ?? '', $in['x'] ?? 0, $in['y'] ?? 0),
            'summary' => $ai->summary($objects->all(), $in['x'] ?? 0, $in['y'] ?? 0),
        };

        $job->step(80, 'Placing it on the board');
        $applied = $sync->applyAi($job->board_id, $job->id, $ops);
        $job->update(['status' => 'done', 'progress' => 100, 'message' => 'Done', 'result' => $applied]);
    }

    public function failed(?Throwable $e): void
    {
        AiJob::whereKey($this->jobId)->update(['status' => 'failed', 'message' => mb_substr($e?->getMessage() ?? 'Failed', 0, 250)]);
    }
}
