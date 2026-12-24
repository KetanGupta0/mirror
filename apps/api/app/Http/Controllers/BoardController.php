<?php

namespace App\Http\Controllers;

use App\Models\Board;
use App\Models\ShareLink;
use App\Support\Role;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;

class BoardController extends Controller
{
    public function show(Request $request, Board $board)
    {
        $role = $board->roleFor($request->user());
        abort_unless($role, 403, 'You do not have access to this board.');

        return ['board' => $board, 'role' => $role, 'people' => $board->people()];
    }

    public function update(Request $request, Board $board)
    {
        abort_unless($board->allows($request->user(), Role::EDITOR), 403);
        $board->update($request->validate(['name' => 'required|string|max:120']));

        return $board;
    }

    public function shareLinks(Request $request, Board $board)
    {
        abort_unless($board->allows($request->user(), Role::OWNER), 403, 'Only the owner manages share links.');

        return ShareLink::where('board_id', $board->id)->whereNull('revoked_at')->get();
    }

    public function createShareLink(Request $request, Board $board)
    {
        abort_unless($board->allows($request->user(), Role::OWNER), 403, 'Only the owner can create share links.');
        $data = $request->validate(['role' => ['required', Rule::in([Role::EDITOR, Role::COMMENTER, Role::VIEWER])]]);

        return response()->json(ShareLink::create([
            'board_id' => $board->id, 'token' => Str::random(40), 'role' => $data['role'], 'created_by' => $request->user()->id,
        ]), 201);
    }

    public function revokeShareLink(Request $request, Board $board, ShareLink $link)
    {
        abort_unless($board->allows($request->user(), Role::OWNER) && $link->board_id === $board->id, 403);
        $link->update(['revoked_at' => now()]);

        return response()->noContent();
    }

    /** Opening a share link adds the user to the board with the link's role (never lowers a higher role). */
    public function join(Request $request, string $token)
    {
        $link = ShareLink::where('token', $token)->whereNull('revoked_at')->firstOrFail();
        $board = $link->board;
        $user = $request->user();
        if (! Role::atLeast($board->roleFor($user), $link->role)) {
            $board->members()->syncWithoutDetaching([$user->id => ['role' => $link->role]]);
        }

        return ['board_id' => $board->id, 'role' => $board->roleFor($user)];
    }
}
