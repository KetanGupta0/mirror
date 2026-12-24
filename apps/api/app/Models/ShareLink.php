<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class ShareLink extends Model
{
    protected $fillable = ['board_id', 'token', 'role', 'created_by', 'revoked_at'];

    protected $casts = ['revoked_at' => 'datetime'];

    public function board()
    {
        return $this->belongsTo(Board::class);
    }
}
