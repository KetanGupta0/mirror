<?php

namespace App\Models;

use App\Support\Role;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;

class Board extends Model
{
    use HasUuids;

    protected $fillable = ['workspace_id', 'name', 'created_by'];

    public function workspace(): BelongsTo
    {
        return $this->belongsTo(Workspace::class);
    }

    public function members(): BelongsToMany
    {
        return $this->belongsToMany(User::class, 'board_members')->withPivot('role')->withTimestamps();
    }

    /**
     * The user's effective role: a board role (from a share link or invite) wins,
     * otherwise the workspace role. The sync server runs the same query in SQL.
     */
    public function roleFor(User $user): ?string
    {
        $boardRole = $this->members()->where('users.id', $user->id)->first()?->pivot->role;

        return $boardRole ?? $this->workspace->roleFor($user);
    }

    public function allows(User $user, string $needed): bool
    {
        return Role::atLeast($this->roleFor($user), $needed);
    }

    /** Everyone who can open the board, used for @mentions. */
    public function people()
    {
        $ids = $this->members()->pluck('users.id')
            ->merge($this->workspace->members()->pluck('users.id'))->unique();

        return User::whereIn('id', $ids)->get(['id', 'name', 'email']);
    }
}
