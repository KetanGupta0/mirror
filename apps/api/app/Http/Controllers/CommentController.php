<?php

namespace App\Http\Controllers;

use App\Models\Board;
use App\Models\Comment;
use App\Notifications\MentionedInComment;
use App\Support\Role;
use Illuminate\Http\Request;

class CommentController extends Controller
{
    public function index(Request $request, Board $board)
    {
        abort_unless($board->allows($request->user(), Role::VIEWER), 403);

        return Comment::where('board_id', $board->id)->whereNull('parent_id')
            ->when($request->query('object_id'), fn ($q, $id) => $q->where('object_id', $id))
            ->with(['user:id,name', 'replies'])->oldest()->get();
    }

    public function store(Request $request, Board $board)
    {
        abort_unless($board->allows($request->user(), Role::COMMENTER), 403, 'Viewers cannot comment.');
        $data = $request->validate([
            'object_id' => 'required|string|max:64',
            'body' => 'required|string|max:2000',
            'parent_id' => 'nullable|integer|exists:comments,id',
            'mention_ids' => 'array',
            'mention_ids.*' => 'integer',
        ]);
        $comment = Comment::create([...$data, 'board_id' => $board->id, 'user_id' => $request->user()->id])->load('user:id,name');

        // Mentions: ids picked in the UI, plus any "@Full Name" typed by hand.
        $people = $board->people();
        $ids = collect($data['mention_ids'] ?? []);
        foreach ($people as $person) {
            if (stripos($data['body'], '@'.$person->name) !== false) {
                $ids->push($person->id);
            }
        }
        $people->whereIn('id', $ids->unique()->all())
            ->reject(fn ($p) => $p->id === $request->user()->id)
            ->each(fn ($p) => $p->notify(new MentionedInComment($comment, $board->name)));

        return response()->json($comment, 201);
    }

    public function resolve(Request $request, Comment $comment)
    {
        $board = Board::findOrFail($comment->board_id);
        abort_unless($board->allows($request->user(), Role::COMMENTER), 403);
        $comment->update(['resolved_at' => $comment->resolved_at ? null : now()]);

        return $comment;
    }

    public function notifications(Request $request)
    {
        return $request->user()->notifications()->latest()->limit(30)->get(['id', 'data', 'read_at', 'created_at']);
    }

    public function markRead(Request $request)
    {
        $request->user()->unreadNotifications->markAsRead();

        return response()->noContent();
    }
}
