<?php

use App\Http\Controllers\AiController;
use App\Http\Controllers\AuthController;
use App\Http\Controllers\BoardController;
use App\Http\Controllers\CommentController;
use App\Http\Controllers\EvalController;
use App\Http\Controllers\SyncController;
use App\Http\Controllers\WorkspaceController;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Route;

// One-time setup for hosting without SSH: set INSTALL_KEY in .env, open /api/install/<key> once,
// then empty INSTALL_KEY again. It creates the app key if missing and runs the migrations.
Route::get('/install/{key}', function (string $key) {
    $expected = (string) config('app.install_key', '');
    abort_unless(strlen($expected) >= 16 && hash_equals($expected, $key), 404);
    $out = '';
    if (! config('app.key')) {
        Artisan::call('key:generate', ['--force' => true]);
        $out .= Artisan::output();
    }
    Artisan::call('migrate', ['--force' => true]);
    $out .= Artisan::output();
    Artisan::call('config:clear');

    return response("<pre>{$out}\nDone. Now set INSTALL_KEY= (empty) in .env.</pre>");
});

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

    // Realtime sync and the board's CRDT
    Route::get('/boards/{board}/state', [SyncController::class, 'state']);
    Route::post('/boards/{board}/sync', [SyncController::class, 'sync']);
    // Contest test hooks
    Route::get('/boards/{board}/objects', [SyncController::class, 'objects']);
    Route::post('/boards/{board}/objects', [SyncController::class, 'createObject']);
    Route::patch('/boards/{board}/objects/{objectId}', [SyncController::class, 'updateObject']);
    Route::delete('/boards/{board}/objects/{objectId}', [SyncController::class, 'deleteObject']);
    // Version history
    Route::get('/boards/{board}/versions', [SyncController::class, 'versions']);
    Route::post('/boards/{board}/versions', [SyncController::class, 'saveVersion']);
    Route::post('/boards/{board}/versions/{versionId}/restore', [SyncController::class, 'restore']);

    Route::post('/boards/{board}/ai', [AiController::class, 'start']);
    Route::get('/ai-jobs/{aiJob}', [AiController::class, 'show']);
    Route::post('/ai-jobs/{aiJob}/undo', [AiController::class, 'undo']);
});
