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

        // CRDT storage, written by the sync server.
        // board_updates: every incremental Yjs update, in order.
        Schema::create('board_updates', function (Blueprint $table) {
            $table->bigIncrements('seq');
            $table->uuid('board_id')->index();
            $table->binary('data');
            $table->timestamp('created_at')->useCurrent();
        });
        // board_snapshots: one compacted Yjs state per board; covers all updates up to last_seq.
        Schema::create('board_snapshots', function (Blueprint $table) {
            $table->uuid('board_id')->primary();
            $table->binary('data');
            $table->unsignedBigInteger('last_seq');
            $table->timestamp('updated_at')->useCurrent();
        });
        // board_versions: named points in history that can be restored.
        Schema::create('board_versions', function (Blueprint $table) {
            $table->id();
            $table->uuid('board_id')->index();
            $table->string('label')->nullable();
            $table->binary('data');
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
        foreach (['ai_jobs', 'notifications', 'comments', 'board_versions', 'board_snapshots', 'board_updates', 'share_links', 'board_members', 'boards', 'workspace_members', 'workspaces'] as $t) {
            Schema::dropIfExists($t);
        }
    }
};
