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
        $res = Http::withToken(config('services.llm.api_key'))->timeout(60)
            ->post(rtrim(config('services.llm.base_url'), '/').'/chat/completions', [
                'model' => config('services.llm.model'),
                'temperature' => 0.2,
                'response_format' => ['type' => 'json_object'],
                'messages' => [
                    ['role' => 'system', 'content' => $system.' Reply with JSON only.'],
                    ['role' => 'user', 'content' => $user],
                ],
            ])->throw();

        $text = $res->json('choices.0.message.content', '');
        $text = preg_replace('/^```(json)?|```$/m', '', trim($text));
        $data = json_decode($text, true);
        if (! is_array($data)) {
            throw new RuntimeException('The AI reply was not valid JSON.');
        }

        return $data;
    }
}
