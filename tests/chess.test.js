'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Xiangqi = require('../public/chess.js');

function emptyBoard() {
  return Array.from({ length: Xiangqi.RANKS }, () => Array(Xiangqi.FILES).fill(null));
}

function hasMove(moves, file, rank) {
  return moves.some((move) => move.file === file && move.rank === rank);
}

test('初始棋盘有 32 枚棋子，红黑各 16 枚', () => {
  const board = Xiangqi.createInitialBoard();
  const pieces = board.flat().filter(Boolean);
  assert.equal(pieces.length, 32);
  assert.equal(pieces.filter((piece) => Xiangqi.pieceColor(piece) === 'red').length, 16);
  assert.equal(pieces.filter((piece) => Xiangqi.pieceColor(piece) === 'black').length, 16);
});

test('炮不能直接吃相邻障碍，必须隔一个炮架才能吃子', () => {
  const board = emptyBoard();
  board[5][0] = 'C';
  board[4][0] = 'P';
  board[2][0] = 'r';
  board[1][0] = 'p';
  const moves = Xiangqi.pseudoMovesFor(board, 0, 5);
  assert.equal(hasMove(moves, 0, 4), false);
  assert.equal(hasMove(moves, 0, 2), true);
  assert.equal(hasMove(moves, 0, 1), false);
});

test('马脚被挡住时不能向对应方向跳', () => {
  const board = emptyBoard();
  board[9][2] = 'H';
  board[8][2] = 'P';
  let moves = Xiangqi.pseudoMovesFor(board, 2, 9);
  assert.equal(hasMove(moves, 1, 7), false);
  assert.equal(hasMove(moves, 3, 7), false);

  board[8][2] = null;
  moves = Xiangqi.pseudoMovesFor(board, 2, 9);
  assert.equal(hasMove(moves, 1, 7), true);
  assert.equal(hasMove(moves, 3, 7), true);
});

test('相不能过河，塞象眼时也不能走', () => {
  const board = emptyBoard();
  board[7][2] = 'E';
  let moves = Xiangqi.pseudoMovesFor(board, 2, 7);
  assert.equal(hasMove(moves, 0, 5), true);
  assert.equal(hasMove(moves, 4, 5), true);
  assert.equal(moves.some((move) => move.rank < 5), false);

  board[6][3] = 'P';
  moves = Xiangqi.pseudoMovesFor(board, 2, 7);
  assert.equal(hasMove(moves, 4, 5), false);
});

test('将帅不能走出九宫，且同列无遮挡时可以照面', () => {
  const board = emptyBoard();
  board[9][4] = 'K';
  board[0][4] = 'k';
  let moves = Xiangqi.pseudoMovesFor(board, 4, 9);
  assert.equal(hasMove(moves, 4, 0), true);
  assert.equal(hasMove(moves, 4, 8), true);
  assert.equal(hasMove(moves, 3, 9), true);
  assert.equal(hasMove(moves, 4, 5), false);

  board[5][4] = 'P';
  moves = Xiangqi.pseudoMovesFor(board, 4, 9);
  assert.equal(hasMove(moves, 4, 0), false);
});

test('不能走出让己方将帅被将军的棋', () => {
  const board = emptyBoard();
  board[9][4] = 'K';
  board[0][4] = 'r';
  board[7][4] = 'R';
  const moves = Xiangqi.legalMovesForSquare(board, 4, 7);
  assert.equal(hasMove(moves, 3, 7), false);
  assert.equal(hasMove(moves, 4, 6), true);
  assert.equal(hasMove(moves, 4, 0), true);
});

test('非法走法校验和合法落子都会返回准确结果', () => {
  const board = Xiangqi.createInitialBoard();
  const invalid = Xiangqi.validateMove(board, 'red', { file: 0, rank: 6 }, { file: 0, rank: 4 });
  assert.equal(invalid.valid, false);

  const valid = Xiangqi.validateMove(board, 'red', { file: 1, rank: 7 }, { file: 4, rank: 7 });
  assert.equal(valid.valid, true);
  assert.equal(valid.piece, 'C');
  assert.equal(valid.board[7][4], 'C');
  assert.equal(valid.board[7][1], null);
});

test('棋谱使用红黑各自方向的中文记法', () => {
  const board = Xiangqi.createInitialBoard();
  assert.equal(
    Xiangqi.toNotation(board, { file: 7, rank: 7 }, { file: 4, rank: 7 }),
    '炮二平五',
  );
  assert.equal(
    Xiangqi.toNotation(board, { file: 1, rank: 7 }, { file: 4, rank: 7 }),
    '炮八平五',
  );
  assert.equal(
    Xiangqi.toNotation(board, { file: 1, rank: 2 }, { file: 4, rank: 2 }),
    '炮2平5',
  );
});

test('黑方被将死时不会再产生合法走法', () => {
  const board = emptyBoard();
  board[0][4] = 'k';
  board[9][4] = 'K';
  board[1][4] = 'R';
  board[1][3] = 'R';
  board[1][5] = 'R';

  assert.equal(Xiangqi.inCheck(board, 'black'), true);
  assert.equal(Xiangqi.legalMovesForColor(board, 'black').length, 0);
  assert.deepEqual(Xiangqi.getGameStatus(board, 'black'), {
    phase: 'finished',
    winner: 'red',
    reason: 'checkmate',
    check: true,
  });
});
