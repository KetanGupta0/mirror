<?php

namespace App\Support;

/**
 * Board roles, from most to least powerful. Every permission check on the
 * server goes through Role::atLeast(), so the order here is the single rule.
 */
final class Role
{
    public const OWNER = 'owner';
    public const EDITOR = 'editor';
    public const COMMENTER = 'commenter';
    public const VIEWER = 'viewer';

    public const ALL = [self::OWNER, self::EDITOR, self::COMMENTER, self::VIEWER];

    private const RANK = [self::VIEWER => 1, self::COMMENTER => 2, self::EDITOR => 3, self::OWNER => 4];

    public static function atLeast(?string $role, string $needed): bool
    {
        return $role !== null && (self::RANK[$role] ?? 0) >= self::RANK[$needed];
    }
}
