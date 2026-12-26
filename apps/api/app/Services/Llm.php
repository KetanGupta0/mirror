<?php

namespace App\Services;

use Illuminate\Support\Facades\Http;
use RuntimeException;

/** Minimal client for any OpenAI-compatible chat completions endpoint, asking for JSON back. */
class Llm
{
    public function enabled(): bool
    {
        return (bool) config('services.llm.api_key');
    }

    public function json(string $system, string $user): array
    {
        $body = [
            'model' => config('services.llm.model'),
            'temperature' => 0.2,
            'response_format' => ['type' => 'json_object'],
            'messages' => [
                ['role' => 'system', 'content' => $system.' Reply with JSON only.'],
                ['role' => 'user', 'content' => $user],
            ],
        ];
        $url = rtrim(config('services.llm.base_url'), '/').'/chat/completions';
        $res = Http::withToken(config('services.llm.api_key'))->timeout(60)->post($url, $body);
        if ($res->status() === 400) {
            // Some OpenAI-compatible providers or models do not accept JSON mode; ask again without it.
            unset($body['response_format']);
            $res = Http::withToken(config('services.llm.api_key'))->timeout(60)->post($url, $body);
        }
        $res->throw();

        $text = $res->json('choices.0.message.content', '');
        $text = preg_replace('/^```(json)?|```$/m', '', trim($text));
        $data = json_decode($text, true);
        if (! is_array($data)) {
            throw new RuntimeException('The AI reply was not valid JSON.');
        }

        return $data;
    }
}
