<?php

namespace App\Jobs;

use App\Models\AiJob;
use App\Services\Facilitator;
use App\Services\BoardDoc;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Queue\Queueable;
use Throwable;

/**
 * Runs after the HTTP response is sent (shared hosting has no queue daemon), so the request
 * returns at once and the UI polls progress. The result is written as normal CRDT writes,
 * which every browser receives on its next sync, and which can be undone.
 */
class RunFacilitator implements ShouldQueue
{
    use Queueable;

    public int $tries = 1;
    public int $timeout = 120;

    public function __construct(public string $jobId) {}

    public function handle(Facilitator $ai, BoardDoc $doc): void
    {
        $job = AiJob::findOrFail($this->jobId);
        if ($job->status !== 'queued') {
            return; // already picked up by another request
        }
        $job->step(15, 'Reading the board');
        $objects = collect($doc->objects($job->board_id))->map(fn ($d, $id) => ['id' => $id, ...$d])->values();
        $in = $job->input ?? [];

        $job->step(40, 'Thinking');
        $ops = match ($job->type) {
            'cluster' => $ai->cluster($objects->whereIn('id', $in['object_ids'] ?? [])->values()->all()),
            'diagram' => $ai->diagram($in['prompt'] ?? '', $in['x'] ?? 0, $in['y'] ?? 0),
            'summary' => $ai->summary($objects->all(), $in['x'] ?? 0, $in['y'] ?? 0),
        };

        $job->step(80, 'Placing it on the board');
        $applied = $doc->applyAi($job->board_id, $job->id, $ops);
        $job->update(['status' => 'done', 'progress' => 100, 'message' => $ai->note ?? 'Done', 'result' => $applied]);
    }

    /** Run now, in this process, recording any error on the job. */
    public static function runNow(string $jobId): void
    {
        try {
            app()->call([new self($jobId), 'handle']);
        } catch (Throwable $e) {
            (new self($jobId))->failed($e);
        }
    }

    public function failed(?Throwable $e): void
    {
        AiJob::whereKey($this->jobId)->update(['status' => 'failed', 'message' => mb_substr($e?->getMessage() ?? 'Failed', 0, 250)]);
    }
}
