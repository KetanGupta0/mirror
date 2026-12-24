<?php

namespace App\Http\Controllers;

use App\Models\Board;
use App\Models\User;
use App\Models\Workspace;
use App\Support\Role;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class WorkspaceController extends Controller
{
    public function index(Request $request)
    {
        $user = $request->user();
        $workspaces = $user->belongsToMany(Workspace::class, 'workspace_members')->withPivot('role')
            ->with(['boards' => fn ($q) => $q->latest('updated_at')])->get()
            ->map(fn ($w) => ['id' => $w->id, 'name' => $w->name, 'role' => $w->pivot->role, 'boards' => $w->boards]);

        // Boards shared with the user directly (share links), outside their workspaces
        $shared = $user->belongsToMany(Board::class, 'board_members')->withPivot('role')->get()
            ->map(fn ($b) => ['id' => $b->id, 'name' => $b->name, 'role' => $b->pivot->role]);

        return ['workspaces' => $workspaces, 'shared_boards' => $shared];
    }

    public function store(Request $request)
    {
        $data = $request->validate(['name' => 'required|string|max:80']);
        $ws = Workspace::create(['name' => $data['name'], 'owner_id' => $request->user()->id]);
        $ws->members()->attach($request->user()->id, ['role' => Role::OWNER]);

        return response()->json($ws, 201);
    }

    public function addMember(Request $request, Workspace $workspace)
    {
        abort_unless($workspace->roleFor($request->user()) === Role::OWNER, 403, 'Only the owner can add members.');
        $data = $request->validate([
            'email' => 'required|email|exists:users,email',
            'role' => ['required', Rule::in(Role::ALL)],
        ]);
        $member = User::where('email', $data['email'])->first();
        $workspace->members()->syncWithoutDetaching([$member->id => ['role' => $data['role']]]);

        return ['ok' => true];
    }

    public function storeBoard(Request $request, Workspace $workspace)
    {
        abort_unless(Role::atLeast($workspace->roleFor($request->user()), Role::EDITOR), 403, 'Editors and owners can create boards.');
        $data = $request->validate(['name' => 'required|string|max:120']);

        return response()->json(Board::create([
            'workspace_id' => $workspace->id, 'name' => $data['name'], 'created_by' => $request->user()->id,
        ]), 201);
    }
}
