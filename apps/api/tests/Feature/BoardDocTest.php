<?php

namespace Tests\Feature;

use App\Models\Board;
use App\Models\User;
use App\Models\Workspace;
use App\Services\BoardDoc;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class BoardDocTest extends TestCase
{
    use RefreshDatabase;

    private function board(): Board
    {
        $u = User::factory()->create();
        $ws = Workspace::create(['name' => 'W', 'owner_id' => $u->id]);

        return Board::create(['workspace_id' => $ws->id, 'name' => 'B', 'created_by' => $u->id]);
    }

    private function op(string $o, string $f, mixed $v, int $ms, string $client = 'aaaa'): array
    {
        return ['o' => $o, 'f' => $f, 'v' => $v, 't' => sprintf('%015d-%05d-%s', $ms, 0, $client)];
    }

    public function test_merge_is_order_independent_and_idempotent(): void
    {
        $ops = [
            $this->op('n1', 'type', 'sticky', 1), $this->op('n1', 'x', 10, 2, 'a'),
            $this->op('n1', 'x', 20, 3, 'b'), $this->op('n1', 'text', 'hi', 2, 'a'),
            $this->op('n1', 'x', 30, 3, 'c'), // same ms as b: client id "c" > "b" wins the tie
        ];
        $doc = app(BoardDoc::class);
        $results = [];
        foreach ([$ops, array_reverse($ops), [...$ops, ...$ops]] as $order) {
            $b = $this->board();
            foreach ($order as $op) {
                $doc->apply($b->id, [$op], 'x');
            }
            $state = $doc->objects($b->id);
            array_walk($state, fn (&$o) => ksort($o)); // field order does not matter, values do
            $results[] = $state;
        }
        $this->assertSame($results[0], $results[1]);
        $this->assertSame($results[0], $results[2]);
        $this->assertSame(30, $results[0]['n1']['x']);
        $this->assertSame('hi', $results[0]['n1']['text']);
    }

    public function test_delete_and_concurrent_edit_are_ordered_by_time(): void
    {
        $doc = app(BoardDoc::class);
        $b = $this->board();
        $doc->apply($b->id, [$this->op('n1', 'type', 'sticky', 1), $this->op('n1', '_del', true, 5)], 'x');
        $doc->apply($b->id, [$this->op('n1', 'text', 'late edit', 4)], 'y');
        $this->assertArrayNotHasKey('n1', $doc->objects($b->id), 'delete at t=5 beats an edit at t=4');
    }

    public function test_server_writes_win_over_older_client_writes(): void
    {
        $doc = app(BoardDoc::class);
        $b = $this->board();
        $future = (int) (microtime(true) * 1000) + 60000; // a client whose clock runs a minute fast
        $doc->apply($b->id, [$this->op('n1', 'type', 'rect', $future), $this->op('n1', 'x', 1, $future)], 'fast');
        $doc->write($b->id, ['n1' => ['x' => 99]], 'api');
        $this->assertSame(99, $doc->objects($b->id)['n1']['x']);
    }

    public function test_bad_writes_are_dropped(): void
    {
        $clean = app(BoardDoc::class)->sanitize([
            ['o' => 'n1', 'f' => 'type', 'v' => 'virus', 't' => '000000000000001-00000-a'],
            ['o' => 'n1', 'f' => 'password', 'v' => 'x', 't' => '000000000000001-00000-a'],
            ['o' => 'n1', 'f' => 'x', 'v' => 'abc', 't' => '000000000000001-00000-a'],
            ['o' => 'n1', 'f' => 'x', 'v' => 5, 't' => 'not-a-clock'],
            ['o' => 'n1', 'f' => 'x', 'v' => 5, 't' => '000000000000001-00000-a'],
        ]);
        $this->assertCount(1, $clean);
    }
}
