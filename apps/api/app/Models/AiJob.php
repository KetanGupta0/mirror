<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

class AiJob extends Model
{
    use HasUuids;

    protected $fillable = ['board_id', 'user_id', 'type', 'status', 'progress', 'message', 'input', 'result'];

    protected $casts = ['input' => 'array', 'result' => 'array'];

    public function board()
    {
        return $this->belongsTo(Board::class);
    }

    public function step(int $progress, string $message, string $status = 'running'): void
    {
        $this->update(['progress' => $progress, 'message' => $message, 'status' => $status]);
    }
}
