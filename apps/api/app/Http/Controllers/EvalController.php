<?php

namespace App\Http\Controllers;

use App\Models\Board;
use App\Models\User;
use App\Models\Workspace;
use App\Support\Role;
use Illuminate\Support\Str;

/**
 * Test hook required by the contest's automated tests. Only active when EVAL_HOOKS=true.
 * Creates one board with four users, one per role, and returns their tokens.
 */
class EvalController extends Controller
{
    public function session()
    {
        abort_unless(config('services.eval_hooks'), 404);

        $suffix = Str::lower(Str::random(8));
        $users = [];
        foreach (Role::ALL as $role) {
            $users[$role] = User::create([
                'name' => ucfirst($role).' '.$suffix,
                'email' => "{$role}+{$suffix}@eval.mirro.test",
                'password' => Str::random(24),
            ]);
        }

        $ws = Workspace::create(['name' => "Eval {$suffix}", 'owner_id' => $users[Role::OWNER]->id]);
        $ws->members()->attach($users[Role::OWNER]->id, ['role' => Role::OWNER]);
        $board = Board::create(['workspace_id' => $ws->id, 'name' => "Eval board {$suffix}", 'created_by' => $users[Role::OWNER]->id]);
        foreach ($users as $role => $user) {
            $board->members()->attach($user->id, ['role' => $role]);
        }

        return response()->json([
            'board_id' => $board->id,
            'owner_token' => $users[Role::OWNER]->createToken('eval')->plainTextToken,
            'editor_token' => $users[Role::EDITOR]->createToken('eval')->plainTextToken,
            'commenter_token' => $users[Role::COMMENTER]->createToken('eval')->plainTextToken,
            'viewer_token' => $users[Role::VIEWER]->createToken('eval')->plainTextToken,
        ], 201);
    }
}
