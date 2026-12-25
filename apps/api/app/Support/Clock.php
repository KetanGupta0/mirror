<?php

namespace App\Support;

/**
 * Hybrid logical clock timestamps: "<ms, 15 digits>-<counter, 5 digits>-<client id>".
 * Fixed width, so comparing two timestamps as strings orders them correctly.
 * The later timestamp wins a field (last writer wins); the client id breaks exact ties,
 * so every replica picks the same winner.
 */
final class Clock
{
    public const PATTERN = '/^\d{15}-\d{5}-[A-Za-z0-9_.:-]{1,32}$/';

    public static function make(int $ms, int $counter, string $id): string
    {
        return sprintf('%015d-%05d-%s', $ms, $counter, $id);
    }

    /** A timestamp later than $after (if given) and not earlier than the server's clock. */
    public static function next(?string $after, string $id): string
    {
        $now = (int) floor(microtime(true) * 1000);
        if (! $after) {
            return self::make($now, 0, $id);
        }
        [$ms, $c] = array_map('intval', array_slice(explode('-', $after, 3), 0, 2));

        return $now > $ms ? self::make($now, 0, $id) : self::make($ms, $c + 1, $id);
    }

    public static function valid(mixed $ts): bool
    {
        return is_string($ts) && preg_match(self::PATTERN, $ts) === 1;
    }
}
