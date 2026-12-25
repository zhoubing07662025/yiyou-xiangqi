(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Xiangqi = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const FILES = 9;
  const RANKS = 10;
  const RED = 'red';
  const BLACK = 'black';

  function opposite(color) {
    return color === RED ? BLACK : RED;
  }

  function pieceColor(piece) {
    return piece === piece.toUpperCase() ? RED : BLACK;
  }

  function pieceType(piece) {
    return piece.toUpperCase();
  }

  function inside(file, rank) {
    return Number.isInteger(file) && Number.isInteger(rank) &&
      file >= 0 && file < FILES && rank >= 0 && rank < RANKS;
  }

  function createInitialBoard() {
    const board = Array.from({ length: RANKS }, () => Array(FILES).fill(null));
    const backRank = 'rheakaehr'.split('');

    backRank.forEach((piece, file) => {
      board[0][file] = piece;
      board[9][file] = piece.toUpperCase();
    });

    board[2][1] = 'c';
    board[2][7] = 'c';
    board[7][1] = 'C';
    board[7][7] = 'C';

    for (let file = 0; file < FILES; file += 2) {
      board[3][file] = 'p';
      board[6][file] = 'P';
    }

    return board;
  }

  function cloneBoard(board) {
    return board.map((rank) => rank.slice());
  }

  function inPalace(color, file, rank) {
    if (file < 3 || file > 5) return false;
    return color === RED ? rank >= 7 && rank <= 9 : rank >= 0 && rank <= 2;
  }

  function findKing(board, color) {
    const king = color === RED ? 'K' : 'k';
    for (let rank = 0; rank < RANKS; rank += 1) {
      for (let file = 0; file < FILES; file += 1) {
        if (board[rank][file] === king) return { file, rank };
      }
    }
    return null;
  }

  function pseudoMovesFor(board, file, rank) {
    if (!inside(file, rank) || !board[rank][file]) return [];

    const piece = board[rank][file];
    const type = pieceType(piece);
    const color = pieceColor(piece);
    const moves = [];

    function add(targetFile, targetRank, emptyOnly) {
      if (!inside(targetFile, targetRank)) return false;
      const target = board[targetRank][targetFile];
      if (!target) {
        moves.push({ file: targetFile, rank: targetRank });
        return true;
      }
      if (!emptyOnly && pieceColor(target) !== color) {
        moves.push({ file: targetFile, rank: targetRank });
      }
      return false;
    }

    if (type === 'K') {
      for (const [df, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const targetFile = file + df;
        const targetRank = rank + dr;
        if (inPalace(color, targetFile, targetRank)) add(targetFile, targetRank, false);
      }

      const opposingKing = findKing(board, opposite(color));
      if (opposingKing && opposingKing.file === file) {
        const step = opposingKing.rank > rank ? 1 : -1;
        let clear = true;
        for (let scan = rank + step; scan !== opposingKing.rank; scan += step) {
          if (board[scan][file]) {
            clear = false;
            break;
          }
        }
        if (clear) add(opposingKing.file, opposingKing.rank, false);
      }
      return moves;
    }

    if (type === 'A') {
      for (const [df, dr] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const targetFile = file + df;
        const targetRank = rank + dr;
        if (inPalace(color, targetFile, targetRank)) add(targetFile, targetRank, false);
      }
      return moves;
    }

    if (type === 'E') {
      for (const [df, dr] of [[2, 2], [2, -2], [-2, 2], [-2, -2]]) {
        const targetFile = file + df;
        const targetRank = rank + dr;
        if (!inside(targetFile, targetRank)) continue;
        if (color === RED && targetRank < 5) continue;
        if (color === BLACK && targetRank > 4) continue;
        if (board[rank + dr / 2][file + df / 2]) continue;
        add(targetFile, targetRank, false);
      }
      return moves;
    }

    if (type === 'H') {
      const jumps = [
        [-2, -1, -1, 0], [-2, 1, -1, 0], [2, -1, 1, 0], [2, 1, 1, 0],
        [-1, -2, 0, -1], [1, -2, 0, -1], [-1, 2, 0, 1], [1, 2, 0, 1],
      ];
      for (const [dr, df, legDr, legDf] of jumps) {
        const legRank = rank + legDr;
        const legFile = file + legDf;
        if (!inside(legFile, legRank) || board[legRank][legFile]) continue;
        add(file + df, rank + dr, false);
      }
      return moves;
    }

    if (type === 'R' || type === 'C') {
      for (const [df, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let targetFile = file + df;
        let targetRank = rank + dr;
        let jumped = false;

        while (inside(targetFile, targetRank)) {
          const target = board[targetRank][targetFile];
          if (type === 'R') {
            if (!target) {
              moves.push({ file: targetFile, rank: targetRank });
            } else {
              if (pieceColor(target) !== color) moves.push({ file: targetFile, rank: targetRank });
              break;
            }
          } else if (!target) {
            if (!jumped) moves.push({ file: targetFile, rank: targetRank });
          } else if (!jumped) {
            jumped = true;
          } else {
            if (pieceColor(target) !== color) moves.push({ file: targetFile, rank: targetRank });
            break;
          }
          targetFile += df;
          targetRank += dr;
        }
      }
      return moves;
    }

    if (type === 'P') {
      const forward = color === RED ? -1 : 1;
      add(file, rank + forward, false);
      const crossedRiver = color === RED ? rank <= 4 : rank >= 5;
      if (crossedRiver) {
        add(file - 1, rank, false);
        add(file + 1, rank, false);
      }
    }

    return moves;
  }

  function isSquareAttacked(board, targetFile, targetRank, byColor) {
    for (let rank = 0; rank < RANKS; rank += 1) {
      for (let file = 0; file < FILES; file += 1) {
        const piece = board[rank][file];
        if (!piece || pieceColor(piece) !== byColor) continue;
        const attacks = pseudoMovesFor(board, file, rank);
        if (attacks.some((move) => move.file === targetFile && move.rank === targetRank)) {
          return true;
        }
      }
    }
    return false;
  }

  function inCheck(board, color) {
    const king = findKing(board, color);
    if (!king) return true;
    return isSquareAttacked(board, king.file, king.rank, opposite(color));
  }

  function applyMove(board, from, to) {
    if (!inside(from.file, from.rank) || !inside(to.file, to.rank)) return null;
    const next = cloneBoard(board);
    const piece = next[from.rank][from.file];
    if (!piece) return null;
    const captured = next[to.rank][to.file];
    next[to.rank][to.file] = piece;
    next[from.rank][from.file] = null;
    return { board: next, piece, captured };
  }

  function toDisplaySquare(square, viewerColor) {
    if (viewerColor === RED) return { file: square.file, rank: square.rank };
    return {
      file: FILES - 1 - square.file,
      rank: RANKS - 1 - square.rank,
    };
  }

  function legalMovesForSquare(board, file, rank) {
    if (!inside(file, rank) || !board[rank][file]) return [];
    const color = pieceColor(board[rank][file]);
    return pseudoMovesFor(board, file, rank).filter((to) => {
      const result = applyMove(board, { file, rank }, to);
      return result && !inCheck(result.board, color);
    });
  }

  function legalMovesForColor(board, color) {
    const moves = [];
    for (let rank = 0; rank < RANKS; rank += 1) {
      for (let file = 0; file < FILES; file += 1) {
        const piece = board[rank][file];
        if (!piece || pieceColor(piece) !== color) continue;
        for (const to of legalMovesForSquare(board, file, rank)) {
          moves.push({ from: { file, rank }, to });
        }
      }
    }
    return moves;
  }

  function validateMove(board, turn, from, to) {
    if (!inside(from && from.file, from && from.rank) || !inside(to && to.file, to && to.rank)) {
      return { valid: false, error: '落点不在棋盘内' };
    }
    const piece = board[from.rank][from.file];
    if (!piece) return { valid: false, error: '起点没有棋子' };
    if (pieceColor(piece) !== turn) return { valid: false, error: '现在不能移动这枚棋子' };
    const legal = legalMovesForSquare(board, from.file, from.rank)
      .some((move) => move.file === to.file && move.rank === to.rank);
    if (!legal) return { valid: false, error: '这步棋不符合走法，或会让己方将帅被将军' };
    const result = applyMove(board, from, to);
    return { valid: true, piece, captured: result.captured, board: result.board };
  }

  function getGameStatus(board, turn) {
    if (!findKing(board, turn)) {
      return { phase: 'finished', winner: opposite(turn), reason: 'kingCaptured', check: true };
    }
    if (legalMovesForColor(board, turn).length > 0) {
      return { phase: 'playing', winner: null, reason: null, check: inCheck(board, turn) };
    }
    return {
      phase: 'finished',
      winner: opposite(turn),
      reason: inCheck(board, turn) ? 'checkmate' : 'stalemate',
      check: inCheck(board, turn),
    };
  }

  const PIECE_NAMES = {
    red: { K: '帅', A: '仕', E: '相', H: '马', R: '车', C: '炮', P: '兵' },
    black: { K: '将', A: '士', E: '象', H: '马', R: '车', C: '炮', P: '卒' },
  };

  function numberLabel(color, value) {
    if (color === BLACK) return String(value);
    return ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'][value] || String(value);
  }

  function fileLabel(color, file) {
    return numberLabel(color, color === RED ? FILES - file : file + 1);
  }

  function toNotation(board, from, to) {
    const piece = board[from.rank][from.file];
    if (!piece) return '';
    const color = pieceColor(piece);
    const type = pieceType(piece);
    const pieceName = PIECE_NAMES[color][type];
    const candidates = [];

    for (let rank = 0; rank < RANKS; rank += 1) {
      for (let file = 0; file < FILES; file += 1) {
        const other = board[rank][file];
        if (!other || other !== piece) continue;
        const canReach = legalMovesForSquare(board, file, rank)
          .some((move) => move.file === to.file && move.rank === to.rank);
        if (canReach) candidates.push({ file, rank });
      }
    }

    let prefix = `${pieceName}${fileLabel(color, from.file)}`;
    if (candidates.length > 1) {
      const sameFile = new Set(candidates.map((item) => item.file)).size < candidates.length;
      if (sameFile) {
        candidates.sort((a, b) => color === RED ? a.rank - b.rank : b.rank - a.rank);
        const index = candidates.findIndex((item) => item.file === from.file && item.rank === from.rank);
        let positionName;
        if (candidates.length === 2) positionName = index === 0 ? '前' : '后';
        else if (candidates.length === 3) positionName = ['前', '中', '后'][index];
        else positionName = `${index + 1}`;
        prefix = `${positionName}${pieceName}`;
      } else {
        prefix = `${pieceName}${fileLabel(color, from.file)}`;
      }
    }

    if (from.rank === to.rank) {
      return `${prefix}平${fileLabel(color, to.file)}`;
    }

    const movingForward = color === RED ? to.rank < from.rank : to.rank > from.rank;
    const action = movingForward ? '进' : '退';
    const diagonalTypes = new Set(['A', 'E', 'H']);
    const value = diagonalTypes.has(type)
      ? (color === RED ? FILES - to.file : to.file + 1)
      : Math.abs(to.rank - from.rank);
    return `${prefix}${action}${numberLabel(color, value)}`;
  }

  return {
    FILES,
    RANKS,
    RED,
    BLACK,
    opposite,
    pieceColor,
    pieceType,
    inside,
    createInitialBoard,
    cloneBoard,
    findKing,
    pseudoMovesFor,
    isSquareAttacked,
    inCheck,
    applyMove,
    toDisplaySquare,
    legalMovesForSquare,
    legalMovesForColor,
    validateMove,
    getGameStatus,
    toNotation,
    PIECE_NAMES,
  };
});
