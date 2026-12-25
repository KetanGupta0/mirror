<?php

use Illuminate\Support\Facades\Route;


// The Vue app (built into public/app) handles every page; /api is the JSON API.
Route::get('/{any?}', function () {
    $index = public_path('app/index.html');
    abort_unless(is_file($index), 503, 'The web app is not built. Run: cd apps/web && npm run build');

    return response()->file($index, ['Cache-Control' => 'no-cache']);
})->where('any', '^(?!api/|up$).*$');
