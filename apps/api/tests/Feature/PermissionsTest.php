<?php

namespace Tests\Feature;

use App\Models\Board;
use App\Models\User;
use App\Models\Workspace;
use App\Support\Role;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Notification;
use Tests\TestCase;

class PermissionsTest extends TestCase
{
    use RefreshDatabase;

    private function boardWithRoles(): array
    {
        $users = [];
        foreach (Role::ALL as $role) {
            $users[$role] = User::factory()->create(['name' => ucfirst($role)]);
        }
        $ws = Workspace::create(['name' => 'Team', 'owner_id' => $users['owner']->id]);
        foreach ($users as $role => $u) {
            $ws->members()->attach($u->id, ['role' => $role]);
        }
        $board = Board::create(['workspace_id' => $ws->id, 'name' => 'Retro', 'created_by' => $users['owner']->id]);

        return [$board, $users];
    }

    public function test_register_gives_a_token_and_a_workspace(): void
    {
        $r = $this->postJson('/api/auth/register', ['name' => 'Asha', 'email' => 'asha@example.com', 'password' => 'secret123']);
        $r->assertCreated()->assertJsonStructure(['token', 'user']);
        $this->withToken($r->json('token'))->getJson('/api/workspaces')
            ->assertOk()->assertJsonPath('workspaces.0.role', 'owner');
    }

    public function test_roles_are_enforced_on_the_server(): void
    {
        [$board, $u] = $this->boardWithRoles();

        $this->actingAs($u['viewer'])->postJson("/api/boards/{$board->id}/comments", ['object_id' => 'x', 'body' => 'hi'])->assertForbidden();
        $this->actingAs($u['commenter'])->postJson("/api/boards/{$board->id}/comments", ['object_id' => 'x', 'body' => 'hi'])->assertCreated();
        $this->actingAs($u['commenter'])->postJson("/api/boards/{$board->id}/ai", ['type' => 'summary'])->assertForbidden();
        $this->actingAs($u['editor'])->postJson("/api/boards/{$board->id}/share-links", ['role' => 'viewer'])->assertForbidden();
        $this->actingAs($u['owner'])->postJson("/api/boards/{$board->id}/share-links", ['role' => 'viewer'])->assertCreated();

        $stranger = User::factory()->create();
        $this->actingAs($stranger)->getJson("/api/boards/{$board->id}")->assertForbidden();
    }

    public function test_share_link_adds_the_user_with_its_role_and_never_downgrades(): void
    {
        [$board, $u] = $this->boardWithRoles();
        $token = $this->actingAs($u['owner'])->postJson("/api/boards/{$board->id}/share-links", ['role' => 'commenter'])->json('token');

        $guest = User::factory()->create();
        $this->actingAs($guest)->postJson("/api/share/{$token}/join")->assertOk()->assertJsonPath('role', 'commenter');
        $this->actingAs($u['editor'])->postJson("/api/share/{$token}/join")->assertOk()->assertJsonPath('role', 'editor');
    }

    public function test_mentions_notify_the_person(): void
    {
        Notification::fake();
        [$board, $u] = $this->boardWithRoles();
        $this->actingAs($u['editor'])->postJson("/api/boards/{$board->id}/comments", [
            'object_id' => 'sticky-1', 'body' => 'Can @Owner check this?',
        ])->assertCreated();
        Notification::assertSentTo($u['owner'], \App\Notifications\MentionedInComment::class);
        Notification::assertNotSentTo($u['viewer'], \App\Notifications\MentionedInComment::class);
    }

    public function test_eval_session_is_off_unless_enabled(): void
    {
        config(['services.eval_hooks' => false]);
        $this->postJson('/api/eval/session')->assertNotFound();

        config(['services.eval_hooks' => true]);
        $this->postJson('/api/eval/session')->assertCreated()
            ->assertJsonStructure(['board_id', 'owner_token', 'editor_token', 'commenter_token', 'viewer_token']);
    }
}
