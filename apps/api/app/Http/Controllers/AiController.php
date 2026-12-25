<?php

namespace App\Http\Controllers;

use App\Jobs\RunFacilitator;
use App\Models\AiJob;
use App\Models\Board;
use App\Services\BoardDoc;
use App\Support\Role;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class AiController extends Controller
{
    public function start(Request $request, Board $board)
    {
        abort_unless($board->allows($request->user(), Role::EDITOR), 403, 'Only editors can run the AI facilitator.');
        $data = $request->validate([
            'type' => ['required', Rule::in(['cluster', 'diagram', 'summary'])],
            'object_ids' => 'required_if:type,cluster|array',
            'prompt' => 'required_if:type,diagram|nullable|string|max:500',
            'x' => 'numeric', 'y' => 'numeric',
        ]);
        $job = AiJob::create([
            'board_id' => $board->id, 'user_id' => $request->user()->id, 'type' => $data['type'],
            'progress' => 5, 'message' => 'Queued', 'input' => $data,
        ]);
        // No queue daemon on shared hosting: the work runs right after the response is sent.
        dispatch(fn () => RunFacilitator::runNow($job->id))->afterResponse();

        return response()->json($job, 202);
    }

    public function show(Request $request, AiJob $aiJob)
    {
        abort_unless($aiJob->board->allows($request->user(), Role::VIEWER), 403);
        // Fallback if the after-response run never started (some hosts end the process early).
        if ($aiJob->status === 'queued' && $aiJob->created_at->lt(now()->subSeconds(15))) {
            RunFacilitator::runNow($aiJob->id);
            $aiJob->refresh();
        }

        return $aiJob;
    }

    /** Any editor can undo an AI edit for everyone; it reverses exactly what that job wrote. */
    public function undo(Request $request, AiJob $aiJob, BoardDoc $doc)
    {
        abort_unless($aiJob->board->allows($request->user(), Role::EDITOR), 403);
        abort_unless($aiJob->status === 'done', 422, 'Only a finished AI edit can be undone.');
        $doc->undoAi($aiJob->board_id, $aiJob->result ?? []);
        $aiJob->update(['status' => 'undone', 'message' => 'Undone by '.$request->user()->name]);

        return $aiJob;
    }
}
