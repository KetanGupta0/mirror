<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('workspaces', function (Blueprint $table) {
            $table->id();
            $table->string('name');
            $table->foreignId('owner_id')->constrained('users')->cascadeOnDelete();
            $table->timestamps();
        });

        // Role of a user in a workspace: owner | editor | commenter | viewer
        Schema::create('workspace_members', function (Blueprint $table) {
            $table->id();
            $table->foreignId('workspace_id')->constrained()->cascadeOnDelete();
            $table->foreignId('user_id')->constrained()->cascadeOnDelete();
            $table->string('role', 16);
            $table->timestamps();
            $table->unique(['workspace_id', 'user_id']);
        });

        Schema::create('boards', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignId('workspace_id')->constrained()->cascadeOnDelete();
            $table->string('name');
            $table->foreignId('created_by')->constrained('users');
            $table->timestamps();
        });

        // A board-level role overrides the workspace role (used by share links and the eval session)
        Schema::create('board_members', function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->foreignId('user_id')->constrained()->cascadeOnDelete();
            $table->string('role', 16);
            $table->timestamps();
            $table->unique(['board_id', 'user_id']);
        });

        Schema::create('share_links', function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->string('token', 64)->unique();
            $table->string('role', 16);
            $table->foreignId('created_by')->constrained('users');
            $table->timestamp('revoked_at')->nullable();
            $table->timestamps();
        });

        // CRDT storage. The board state is a last-writer-wins map of objects and fields:
        // every field carries the timestamp (hybrid logical clock) of the write that set it.
        // board_objects is the merged state (the snapshot); board_ops is the ordered log of
        // accepted writes that browsers poll for.
        Schema::create('board_objects', function (Blueprint $table) {
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->string('object_id', 64);
            $table->json('data');
            $table->json('clocks');
            $table->unsignedBigInteger('updated_seq')->default(0);
            $table->primary(['board_id', 'object_id']);
        });
        Schema::create('board_ops', function (Blueprint $table) {
            $table->bigIncrements('seq');
            $table->uuid('board_id');
            $table->string('object_id', 64);
            $table->string('field', 32);
            $table->json('value')->nullable();
            $table->string('ts', 48);
            $table->string('client_id', 40);
            $table->timestamp('created_at')->useCurrent();
            $table->index(['board_id', 'seq']);
        });
        // board_versions: named points in history that can be restored.
        Schema::create('board_versions', function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->string('label')->nullable();
            $table->longText('data');
            $table->unsignedInteger('object_count')->default(0);
            $table->foreignId('created_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamp('created_at')->useCurrent();
        });

        Schema::create('comments', function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->string('object_id', 64)->index();
            $table->foreignId('parent_id')->nullable()->constrained('comments')->cascadeOnDelete();
            $table->foreignId('user_id')->constrained()->cascadeOnDelete();
            $table->text('body');
            $table->timestamp('resolved_at')->nullable();
            $table->timestamps();
        });

        Schema::create('notifications', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('type');
            $table->morphs('notifiable');
            $table->text('data');
            $table->timestamp('read_at')->nullable();
            $table->timestamps();
        });

        Schema::create('ai_jobs', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('board_id')->constrained()->cascadeOnDelete();
            $table->foreignId('user_id')->constrained()->cascadeOnDelete();
            $table->string('type', 16); // cluster | diagram | summary
            $table->string('status', 16)->default('queued'); // queued | running | done | failed | undone
            $table->unsignedTinyInteger('progress')->default(0);
            $table->string('message')->nullable();
            $table->json('input')->nullable();
            $table->json('result')->nullable();
            $table->timestamps();
        });
    }

    public function down(): void
    {
        foreach (['ai_jobs', 'notifications', 'comments', 'board_versions', 'board_ops', 'board_objects', 'share_links', 'board_members', 'boards', 'workspace_members', 'workspaces'] as $t) {
            Schema::dropIfExists($t);
        }
    }
};
