<?php

namespace App\Notifications;

use App\Models\Comment;
use Illuminate\Notifications\Notification;

class MentionedInComment extends Notification
{
    public function __construct(public Comment $comment, public string $boardName) {}

    public function via(object $notifiable): array
    {
        return ['database'];
    }

    public function toArray(object $notifiable): array
    {
        return [
            'kind' => 'mention',
            'board_id' => $this->comment->board_id,
            'board_name' => $this->boardName,
            'object_id' => $this->comment->object_id,
            'comment_id' => $this->comment->id,
            'by' => $this->comment->user->name,
            'excerpt' => mb_substr($this->comment->body, 0, 120),
        ];
    }
}
