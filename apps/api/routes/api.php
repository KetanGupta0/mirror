<?php

use App\Http\Controllers\AiController;
use App\Http\Controllers\AuthController;
use App\Http\Controllers\BoardController;
use App\Http\Controllers\CommentController;
use App\Http\Controllers\EvalController;
use App\Http\Controllers\WorkspaceController;
use Illuminate\Support\Facades\Route;

// Note: /api/boards/{id}/objects and /api/boards/{id}/versions are served by the sync server
// (they read and write the live CRDT document). The proxy in front routes them there.

Route::post('/auth/register', [AuthController::class, 'register']);
Route::post('/auth/login', [AuthController::class, 'login'])->middleware('throttle:20,1');
Route::post('/eval/session', [EvalController::class, 'session']);

Route::middleware('auth:sanctum')->group(function () {
    Route::get('/auth/me', [AuthController::class, 'me']);
    Route::post('/auth/logout', [AuthController::class, 'logout']);

    Route::get('/workspaces', [WorkspaceController::class, 'index']);
    Route::post('/workspaces', [WorkspaceController::class, 'store']);
    Route::post('/workspaces/{workspace}/members', [WorkspaceController::class, 'addMember']);
    Route::post('/workspaces/{workspace}/boards', [WorkspaceController::class, 'storeBoard']);

    Route::get('/boards/{board}', [BoardController::class, 'show']);
    Route::patch('/boards/{board}', [BoardController::class, 'update']);
    Route::get('/boards/{board}/share-links', [BoardController::class, 'shareLinks']);
    Route::post('/boards/{board}/share-links', [BoardController::class, 'createShareLink']);
    Route::delete('/boards/{board}/share-links/{link}', [BoardController::class, 'revokeShareLink']);
    Route::post('/share/{token}/join', [BoardController::class, 'join']);

    Route::get('/boards/{board}/comments', [CommentController::class, 'index']);
    Route::post('/boards/{board}/comments', [CommentController::class, 'store']);
    Route::post('/comments/{comment}/resolve', [CommentController::class, 'resolve']);
    Route::get('/notifications', [CommentController::class, 'notifications']);
    Route::post('/notifications/read', [CommentController::class, 'markRead']);

    Route::post('/boards/{board}/ai', [AiController::class, 'start']);
    Route::get('/ai-jobs/{aiJob}', [AiController::class, 'show']);
    Route::post('/ai-jobs/{aiJob}/undo', [AiController::class, 'undo']);
});
