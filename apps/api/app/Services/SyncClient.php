<?php

namespace App\Services;

use Illuminate\Support\Facades\Http;

/**
 * Talks to the sync server's internal endpoints. Only the API and the AI worker
 * use these; they are protected by a shared secret and not exposed publicly.
 */
class SyncClient
{
    private function http()
    {
        return Http::baseUrl(rtrim(config('services.sync.url'), '/'))
            ->withHeaders(['X-Internal-Secret' => config('services.sync.secret')])
            ->timeout(20)->acceptJson();
    }

    public function objects(string $boardId): array
    {
        return $this->http()->get("/internal/boards/{$boardId}/objects")->throw()->json('objects', []);
    }

    /** Apply AI operations as ONE CRDT transaction with origin "ai". Returns created ids. */
    public function applyAi(string $boardId, string $jobId, array $ops): array
    {
        return $this->http()->post("/internal/boards/{$boardId}/ai-apply", ['job_id' => $jobId, 'ops' => $ops])->throw()->json();
    }

    public function undoAi(string $boardId, string $jobId): array
    {
        return $this->http()->post("/internal/boards/{$boardId}/ai-undo", ['job_id' => $jobId])->throw()->json();
    }
}
