(function () {
  'use strict';

  const X = window.Xiangqi;
  const COLORS = { red: '红方', black: '黑方' };
  const KING_CHARS = { red: '帅', black: '将' };
  const STORAGE_PREFIX = 'yiyou-xiangqi-session:';
  const POLL_INTERVAL = 8000;
  const JOIN_RETRY_DELAY_MS = 5600;
  const X_PAD = 55;
  const Y_PAD = 55;
  const CELL_X = 98.75;
  const CELL_Y = 99;

  const byId = (id) => document.getElementById(id);
  const elements = {
    landingView: byId('landingView'),
    gameView: byId('gameView'),
    createButton: byId('createButton'),
    joinForm: byId('joinForm'),
    roomCodeInput: byId('roomCodeInput'),
    landingError: byId('landingError'),
    localWarning: byId('localWarning'),
    browserWarning: byId('browserWarning'),
    modalLocalWarning: byId('modalLocalWarning'),
    homeButton: byId('homeButton'),
    roomIdLabel: byId('roomIdLabel'),
    connectionState: byId('connectionState'),
    opponentCard: byId('opponentCard'),
    selfCard: byId('selfCard'),
    opponentStatus: byId('opponentStatus'),
    selfStatus: byId('selfStatus'),
    selfTitle: byId('selfTitle'),
    selfSubtitle: byId('selfSubtitle'),
    opponentConnection: byId('opponentConnection'),
    selfConnection: byId('selfConnection'),
    blackCaptured: byId('blackCaptured'),
    redCaptured: byId('redCaptured'),
    turnBar: byId('turnBar'),
    turnBarText: byId('turnBarText'),
    turnBarHint: byId('turnBarHint'),
    turnBarRoom: byId('turnBarRoom'),
    boardSurface: byId('boardSurface'),
    piecesLayer: byId('piecesLayer'),
    legalMovesLayer: byId('legalMovesLayer'),
    boardBanner: byId('boardBanner'),
    boardBannerKicker: byId('boardBannerKicker'),
    boardBannerTitle: byId('boardBannerTitle'),
    boardBannerText: byId('boardBannerText'),
    waitingPanel: byId('waitingPanel'),
    inviteButton: byId('inviteButton'),
    playingActions: byId('playingActions'),
    drawButton: byId('drawButton'),
    resignButton: byId('resignButton'),
    drawRequestPanel: byId('drawRequestPanel'),
    drawRequestText: byId('drawRequestText'),
    acceptDrawButton: byId('acceptDrawButton'),
    declineDrawButton: byId('declineDrawButton'),
    finishedPanel: byId('finishedPanel'),
    finishedTitle: byId('finishedTitle'),
    finishedText: byId('finishedText'),
    rematchButton: byId('rematchButton'),
    moveCount: byId('moveCount'),
    historyEmpty: byId('historyEmpty'),
    historyList: byId('historyList'),
    inviteModal: byId('inviteModal'),
    inviteRoomCode: byId('inviteRoomCode'),
    inviteLinkInput: byId('inviteLinkInput'),
    copyLinkButton: byId('copyLinkButton'),
    shareButton: byId('shareButton'),
    shareHint: byId('shareHint'),
    loadingOverlay: byId('loadingOverlay'),
    loadingText: byId('loadingText'),
    toast: byId('toast'),
  };

  const session = {
    roomId: null,
    token: null,
    color: null,
    state: null,
    selected: null,
    legalTargets: [],
    submitting: false,
    eventSource: null,
    pollTimer: null,
    toastTimer: null,
  };

  function normalizeRoomCode(value) {
    return String(value || '').replace(/\D/g, '').slice(0, 4);
  }

  function isLocalHost() {
    const host = location.hostname;
    if (['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1'].includes(host)) return true;
    if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
    const private172 = host.match(/^172\.(\d+)\./);
    return Boolean(private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31);
  }

  function roomUrl(roomId) {
    const url = new URL(location.href);
    url.search = `?room=${roomId}`;
    url.hash = '';
    return url.toString();
  }

  function setUrlRoom(roomId, replace) {
    const method = replace ? 'replaceState' : 'pushState';
    history[method]({ roomId }, '', roomId ? roomUrl(roomId) : location.pathname);
  }

  function storageKeys(roomId) {
    return `${STORAGE_PREFIX}${roomId}`;
  }

  function saveSession(roomId, data) {
    const serialized = JSON.stringify(data);
    try {
      localStorage.setItem(storageKeys(roomId), serialized);
    } catch {
      try {
        sessionStorage.setItem(storageKeys(roomId), serialized);
      } catch {
        // The live page still works even when browser storage is unavailable.
      }
    }
  }

  function readSession(roomId) {
    for (const storage of [localStorage, sessionStorage]) {
      try {
        const raw = storage.getItem(storageKeys(roomId));
        if (!raw) continue;
        const data = JSON.parse(raw);
        if (/^[a-f0-9]{64}$/.test(data.token) && ['red', 'black'].includes(data.color)) return data;
      } catch {
        // Try the next storage mechanism.
      }
    }
    return null;
  }

  function removeSession(roomId) {
    try { localStorage.removeItem(storageKeys(roomId)); } catch {}
    try { sessionStorage.removeItem(storageKeys(roomId)); } catch {}
  }

  function makeToken() {
    if (!globalThis.crypto || !globalThis.crypto.getRandomValues) return undefined;
    const bytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function showError(message) {
    elements.landingError.textContent = message;
    elements.landingError.hidden = false;
  }

  function clearError() {
    elements.landingError.hidden = true;
    elements.landingError.textContent = '';
  }

  function setLoading(visible, text) {
    elements.loadingOverlay.hidden = !visible;
    if (text) elements.loadingText.textContent = text;
  }

  function showToast(message, duration = 2200) {
    clearTimeout(session.toastTimer);
    elements.toast.textContent = message;
    elements.toast.hidden = false;
    session.toastTimer = setTimeout(() => {
      elements.toast.hidden = true;
    }, duration);
  }

  function setConnection(status) {
    const labels = { online: '已连接', retrying: '重连中', connecting: '连接中', offline: '已离线' };
    elements.connectionState.dataset.state = status;
    elements.connectionState.querySelector('span').textContent = labels[status] || '连接中';
  }

  async function api(path, options = {}) {
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    if (options.body) headers['Content-Type'] = 'application/json';
    if (session.token) headers.Authorization = `Bearer ${session.token}`;

    let response;
    try {
      response = await fetch(path, {
        method: options.method || 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        cache: 'no-store',
      });
    } catch {
      const networkError = new Error('网络连接失败，请检查网络后重试');
      networkError.code = 'NETWORK_ERROR';
      networkError.status = 0;
      throw networkError;
    }

    let payload = {};
    try { payload = await response.json(); } catch {}
    if (!response.ok) {
      const error = new Error(payload.error?.message || '请求没有成功，请稍后再试');
      error.code = payload.error?.code || 'REQUEST_FAILED';
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  function showLanding() {
    closeEventSource();
    session.roomId = null;
    session.token = null;
    session.color = null;
    session.state = null;
    session.selected = null;
    session.legalTargets = [];
    elements.gameView.hidden = true;
    elements.landingView.hidden = false;
    elements.inviteModal.hidden = true;
    document.title = '弈友象棋 · 和好友隔屏对弈';
  }

  function showGame() {
    elements.landingView.hidden = true;
    elements.gameView.hidden = false;
    document.title = `${session.roomId} · 弈友象棋`;
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function closeEventSource() {
    if (session.eventSource) {
      session.eventSource.close();
      session.eventSource = null;
    }
  }

  function startEventStream() {
    closeEventSource();
    if (!session.roomId || !session.token) return;
    setConnection('connecting');
    const url = `/api/rooms/${session.roomId}/events?token=${encodeURIComponent(session.token)}`;
    const source = new EventSource(url);
    session.eventSource = source;

    source.onopen = () => setConnection('online');
    source.addEventListener('state', (event) => {
      try {
        const state = JSON.parse(event.data);
        applyState(state);
        setConnection('online');
      } catch {
        setConnection('retrying');
      }
    });
    source.onerror = () => {
      if (session.eventSource === source) setConnection('retrying');
    };
  }

  async function syncState(silent = false) {
    if (!session.roomId || !session.token) return null;
    try {
      const result = await api(`/api/rooms/${session.roomId}`);
      applyState(result.state);
      setConnection('online');
      return result.state;
    } catch (error) {
      if (!silent) showToast(error.message);
      if (error.status === 401 || error.status === 404) {
        removeSession(session.roomId);
        setUrlRoom(null, true);
        showLanding();
        showError(error.code === 'ROOM_NOT_FOUND' ? '这个房间已经过期或被清理了，请重新创建一局。' : '本局身份已失效，请重新创建或加入房间。');
      }
      return null;
    }
  }

  async function createRoom() {
    clearError();
    elements.createButton.disabled = true;
    setLoading(true, '正在摆好棋盘…');
    try {
      const token = makeToken();
      const result = await api('/api/rooms', { method: 'POST', body: { token } });
      acceptIdentity(result.roomId, result.token, result.color, result.state);
      setUrlRoom(result.roomId, false);
      showGame();
      render();
      startEventStream();
      openInviteModal();
    } catch (error) {
      showError(error.message);
    } finally {
      elements.createButton.disabled = false;
      setLoading(false);
    }
  }

  function acceptIdentity(roomId, token, color, state) {
    session.roomId = roomId;
    session.token = token;
    session.color = color;
    session.state = state;
    session.selected = null;
    session.legalTargets = [];
    saveSession(roomId, { token, color });
  }

  async function joinWithToken(roomId, token) {
    if (token) saveSession(roomId, { token, color: X.BLACK, pending: true });
    try {
      return await api(`/api/rooms/${roomId}/join`, { method: 'POST', body: { token } });
    } catch (error) {
      if (error.code === 'ROOM_FULL') {
        setLoading(true, '正在确认房间空位…');
        await new Promise((resolve) => window.setTimeout(resolve, JOIN_RETRY_DELAY_MS));
        try {
          return await api(`/api/rooms/${roomId}/join`, { method: 'POST', body: { token } });
        } catch (retryError) {
          error = retryError;
        }
      }
      // Keep a pending token after network or server failures: the join may have
      // reached the server even though its response never reached this phone.
      if (error.status > 0 && error.status < 500) removeSession(roomId);
      throw error;
    }
  }

  function openJoinedRoom(roomId, result, options) {
    acceptIdentity(roomId, result.token, result.color, result.state);
    setUrlRoom(roomId, true);
    showGame();
    render();
    startEventStream();
    if (!options.fromPop) showToast('已进入房间，你执黑。红方先行。');
  }

  async function enterRoom(roomId, options = {}) {
    clearError();
    setLoading(true, '正在寻找棋盘…');
    try {
      const saved = readSession(roomId);
      if (saved) {
        session.token = saved.token;
        try {
          const result = await api(`/api/rooms/${roomId}`);
          acceptIdentity(roomId, saved.token, result.color, result.state);
          setUrlRoom(roomId, true);
          showGame();
          render();
          startEventStream();
          return;
        } catch (error) {
          if (error.status === 404) throw error;
          if (error.status !== 401) throw error;
          // Retry the join with the same client token. This is idempotent if the
          // first request reached the server before the connection dropped.
          const joined = await joinWithToken(roomId, saved.token);
          openJoinedRoom(roomId, joined, options);
          return;
        }
      }

      const token = makeToken();
      const result = await joinWithToken(roomId, token);
      openJoinedRoom(roomId, result, options);
    } catch (error) {
      if (error.status === 404) removeSession(roomId);
      if (options.fromPop) history.replaceState(null, '', location.pathname);
      showLanding();
      setUrlRoom(null, true);
      showError(joinErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }

  function joinErrorMessage(error) {
    if (error.code === 'ROOM_FULL') return '这个房间已经坐满了。请让房主重新创建一个新房间。';
    if (error.code === 'ROOM_NOT_FOUND') return '房间不存在或已经过期。请让房主重新创建房间，再把新的 4 位房间号发来。';
    if (error.code === 'NETWORK_ERROR') return '网络暂时连接不上，已保留你的加入进度。请保持页面打开，稍后再点一次“进入房间”。';
    return error.message;
  }

  async function leaveToLanding() {
    const roomId = session.roomId;
    closeEventSource();
    if (roomId) await syncState(true);
    closeEventSource();
    setUrlRoom(null, false);
    showLanding();
    clearError();
  }

  function applyState(state) {
    if (!state || !session.roomId) return;
    const previous = session.state;
    session.state = state;

    if (previous && state.revision > previous.revision) {
      const latest = state.game.history[state.game.history.length - 1];
      if (state.game.phase === 'finished' && previous.game.phase === 'playing') {
        showToast(resultToast(state.game), 3000);
      } else if (latest && latest.color !== session.color && state.game.history.length > previous.game.history.length) {
        showToast(`对方走了 ${latest.notation}${state.game.inCheck ? '，将军！' : ''}`);
      } else if (state.game.inCheck && state.game.turn === session.color && !previous.game.inCheck) {
        showToast('将军！请先应将');
      } else if (state.game.drawOffer && state.game.drawOffer !== previous.game.drawOffer && state.game.drawOffer !== session.color) {
        showToast('对方申请和棋');
      }
    }

    if (session.selected) {
      const piece = state.game.board[session.selected.rank]?.[session.selected.file];
      if (!piece || X.pieceColor(piece) !== session.color || state.game.phase !== 'playing' || state.game.turn !== session.color) {
        clearSelection();
      }
    }
    render();
  }

  function resultToast(game) {
    if (!game.winner) return '双方同意和棋';
    return `${COLORS[game.winner]}${reasonPhrase(game.reason)}，本局结束`;
  }

  function reasonPhrase(reason) {
    return {
      checkmate: '将死对方',
      stalemate: '困毙对方',
      kingCaptured: '飞将获胜',
      resignation: '获胜',
      agreement: '双方同意和棋',
    }[reason] || '获胜';
  }

  function reasonLabel(reason) {
    return {
      checkmate: '将死',
      stalemate: '困毙',
      kingCaptured: '飞将吃帅',
      resignation: '对方认输',
      agreement: '双方同意',
    }[reason] || '本局结束';
  }

  function render() {
    if (!session.state || !session.roomId) return;
    const { game, players } = session.state;
    const ownColor = session.color;
    const otherColor = X.opposite(ownColor);

    elements.roomIdLabel.textContent = session.roomId;
    elements.turnBarRoom.textContent = session.roomId;
    elements.inviteRoomCode.textContent = session.roomId;
    elements.inviteLinkInput.value = roomUrl(session.roomId);

    renderPlayerCards(game, players, ownColor, otherColor);
    renderStatus(game, players);
    renderBoard(game);
    renderHistory(game.history);
    renderPanels(game);
  }

  function renderPlayerCards(game, players, ownColor, otherColor) {
    const opponentAvatar = elements.opponentCard.querySelector('.player-card__avatar');
    const selfAvatar = elements.selfCard.querySelector('.player-card__avatar');

    elements.opponentCard.className = `player-card player-card--${otherColor}`;
    elements.selfCard.className = `player-card player-card--${ownColor}`;
    opponentAvatar.textContent = KING_CHARS[otherColor];
    selfAvatar.textContent = KING_CHARS[ownColor];
    elements.selfTitle.textContent = COLORS[ownColor];
    elements.selfSubtitle.textContent = `你 · ${ownColor === X.RED ? '先手' : '后手'}`;

    const opponentJoined = players[otherColor].joined;
    elements.opponentConnection.dataset.online = String(Boolean(players[otherColor].connected));
    elements.selfConnection.dataset.online = String(Boolean(players[ownColor].connected));

    if (game.phase === 'waiting') {
      elements.opponentStatus.textContent = '等待朋友加入';
      elements.selfStatus.textContent = '你已执红，等待开局';
    } else {
      elements.opponentStatus.textContent = opponentJoined
        ? `${players[otherColor].connected ? '在线' : '暂时离线'}${game.phase !== 'finished' && game.turn === otherColor ? ' · 思考中' : ''}`
        : '等待朋友加入';
      elements.selfStatus.textContent = `${players[ownColor].connected ? '在线' : '正在重连'}${game.phase !== 'finished' && game.turn === ownColor ? ' · 轮到你' : ''}`;
    }

    renderCaptured(elements.blackCaptured, game.history, otherColor);
    renderCaptured(elements.redCaptured, game.history, ownColor);
  }

  function renderCaptured(container, history, playerColor) {
    container.replaceChildren();
    history.forEach((move) => {
      if (move.color !== playerColor || !move.captured) return;
      const capturedColor = X.pieceColor(move.captured);
      const type = X.pieceType(move.captured);
      const span = document.createElement('span');
      span.dataset.color = capturedColor;
      span.textContent = X.PIECE_NAMES[capturedColor][type];
      span.title = `${COLORS[playerColor]}吃掉${X.PIECE_NAMES[capturedColor][type]}`;
      container.appendChild(span);
    });
  }

  function renderStatus(game, players) {
    elements.turnBar.dataset.tone = 'neutral';
    if (game.phase === 'waiting') {
      elements.turnBarText.textContent = '等待朋友加入';
      elements.turnBarHint.textContent = `房间号 ${session.roomId}`;
      return;
    }

    if (game.phase === 'finished') {
      elements.turnBar.dataset.tone = 'finished';
      elements.turnBarText.textContent = game.winner ? `${COLORS[game.winner]}胜 · ${reasonLabel(game.reason)}` : `和棋 · ${reasonLabel(game.reason)}`;
      elements.turnBarHint.textContent = '本局已结束';
      return;
    }

    if (game.inCheck) {
      elements.turnBar.dataset.tone = 'check';
      elements.turnBarText.textContent = game.turn === session.color ? '你被将军了，请应将' : `${COLORS[game.turn]}被将军`;
    } else if (game.turn === session.color) {
      elements.turnBar.dataset.tone = 'mine';
      elements.turnBarText.textContent = '轮到你走棋';
    } else {
      elements.turnBar.dataset.tone = 'theirs';
      elements.turnBarText.textContent = '等待对方落子';
    }

    if (game.drawOffer === session.color) elements.turnBarHint.textContent = '等待对方回应求和';
    else if (!players[X.opposite(session.color)].connected) elements.turnBarHint.textContent = '对方暂时离线';
    else elements.turnBarHint.textContent = `你执${session.color === X.RED ? '红' : '黑'}`;
  }

  function percentagePosition(square) {
    const displayed = X.toDisplaySquare(square, session.color);
    return {
      left: `${((X_PAD + displayed.file * CELL_X) / 900) * 100}%`,
      top: `${((Y_PAD + displayed.rank * CELL_Y) / 1000) * 100}%`,
    };
  }

  function renderBoard(game) {
    elements.piecesLayer.replaceChildren();
    elements.legalMovesLayer.replaceChildren();

    if (game.lastMove) {
      [game.lastMove.from, game.lastMove.to].forEach((square) => {
        const marker = document.createElement('span');
        marker.className = 'last-move-marker';
        const position = percentagePosition(square);
        marker.style.left = position.left;
        marker.style.top = position.top;
        elements.legalMovesLayer.appendChild(marker);
      });
    }

    const canMove = game.phase === 'playing' && game.turn === session.color && !session.submitting;
    if (session.selected && canMove) {
      session.legalTargets = X.legalMovesForSquare(game.board, session.selected.file, session.selected.rank);
    } else if (!session.selected) {
      session.legalTargets = [];
    }

    if (canMove) {
      session.legalTargets.forEach((target) => {
        const occupied = Boolean(game.board[target.rank][target.file]);
        const marker = document.createElement('span');
        marker.className = `move-marker${occupied ? ' move-marker--capture' : ''}`;
        const position = percentagePosition(target);
        marker.style.left = position.left;
        marker.style.top = position.top;
        elements.legalMovesLayer.appendChild(marker);
      });
    }

    for (let rank = 0; rank < X.RANKS; rank += 1) {
      for (let file = 0; file < X.FILES; file += 1) {
        const piece = game.board[rank][file];
        if (!piece) continue;
        const color = X.pieceColor(piece);
        const type = X.pieceType(piece);
        const pieceName = X.PIECE_NAMES[color][type];
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'piece';
        button.dataset.color = color;
        button.dataset.file = String(file);
        button.dataset.rank = String(rank);
        button.textContent = pieceName;
        const position = percentagePosition({ file, rank });
        button.style.left = position.left;
        button.style.top = position.top;
        button.setAttribute('aria-label', `${COLORS[color]}${pieceName}，第${file + 1}列第${rank + 1}行`);

        if (canMove && color === session.color) {
          button.classList.add('is-movable');
          button.tabIndex = 0;
        } else {
          button.tabIndex = -1;
        }
        if (session.selected && session.selected.file === file && session.selected.rank === rank) {
          button.classList.add('is-selected');
        }
        if (game.inCheck && type === 'K' && color === game.turn) {
          button.classList.add('is-check');
        }
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          handleSquareClick(file, rank);
        });
        elements.piecesLayer.appendChild(button);
      }
    }

    if (game.phase === 'finished') {
      elements.boardBanner.hidden = false;
      elements.boardBannerKicker.textContent = reasonLabel(game.reason);
      elements.boardBannerTitle.textContent = game.winner ? `${COLORS[game.winner]}胜` : '握手言和';
      elements.boardBannerText.textContent = game.winner === session.color ? '这一局，你赢了！' : game.winner ? '胜负已分，下一局再战。' : '双方同意和棋。';
    } else {
      elements.boardBanner.hidden = true;
    }
  }

  function clearSelection() {
    session.selected = null;
    session.legalTargets = [];
  }

  function handleSquareClick(file, rank) {
    const state = session.state;
    if (!state || session.submitting) return;
    const game = state.game;
    if (game.phase !== 'playing') return;
    if (game.turn !== session.color) {
      const clicked = game.board[rank][file];
      if (game.inCheck && clicked && X.pieceType(clicked) === 'K') {
        showToast('已将军！对方无路可解时自动判胜，不需要吃掉将帅');
      } else {
        showToast('还没轮到你走棋');
      }
      return;
    }

    if (session.selected) {
      const target = session.legalTargets.find((move) => move.file === file && move.rank === rank);
      if (target) {
        submitMove(session.selected, target);
        return;
      }
    }

    const piece = game.board[rank][file];
    if (piece && X.pieceColor(piece) === session.color) {
      if (session.selected && session.selected.file === file && session.selected.rank === rank) clearSelection();
      else {
        session.selected = { file, rank };
        session.legalTargets = X.legalMovesForSquare(game.board, file, rank);
        if (session.legalTargets.length === 0) showToast('这枚棋子暂时没有可走的合法位置');
      }
      renderBoard(game);
    } else if (session.selected) {
      if (piece && X.pieceType(piece) === 'K') {
        showToast('将帅受到九宫和照面规则保护，将死对方即可获胜');
      } else {
        showToast('这步棋走不了，请换个位置');
      }
    }
  }

  function nearestIntersection(event) {
    const rect = elements.boardSurface.getBoundingClientRect();
    const svgX = ((event.clientX - rect.left) / rect.width) * 900;
    const svgY = ((event.clientY - rect.top) / rect.height) * 1000;
    const file = Math.round((svgX - X_PAD) / CELL_X);
    const rank = Math.round((svgY - Y_PAD) / CELL_Y);
    if (!X.inside(file, rank)) return null;
    const distanceX = Math.abs(svgX - (X_PAD + file * CELL_X));
    const distanceY = Math.abs(svgY - (Y_PAD + rank * CELL_Y));
    if (distanceX > CELL_X * 0.52 || distanceY > CELL_Y * 0.52) return null;
    return X.toDisplaySquare({ file, rank }, session.color);
  }

  async function submitMove(from, to) {
    if (session.submitting || !session.state) return;
    session.submitting = true;
    renderBoard(session.state.game);
    try {
      const result = await api(`/api/rooms/${session.roomId}/move`, {
        method: 'POST',
        body: { token: session.token, from, to, expectedRevision: session.state.revision },
      });
      clearSelection();
      session.submitting = false;
      applyState(result.state);
      if (navigator.vibrate) navigator.vibrate(12);
    } catch (error) {
      clearSelection();
      if (error.code === 'STATE_CHANGED' || error.code === 'NOT_YOUR_TURN') {
        await syncState(true);
        showToast('棋局刚刚更新，请按最新局面落子');
      } else {
        showToast(error.message);
      }
    } finally {
      session.submitting = false;
      if (session.state) renderBoard(session.state.game);
    }
  }

  function renderHistory(history) {
    elements.historyList.replaceChildren();
    elements.moveCount.textContent = `${history.length} 手`;
    elements.historyEmpty.hidden = history.length > 0;
    elements.historyList.hidden = history.length === 0;
    if (history.length === 0) return;

    for (let index = 0; index < history.length; index += 2) {
      const redMove = history[index];
      const blackMove = history[index + 1];
      const row = document.createElement('li');
      row.className = 'history-turn';

      const number = document.createElement('span');
      number.className = 'history-turn__number';
      number.textContent = String(index / 2 + 1).padStart(2, '0');
      row.appendChild(number);
      row.appendChild(historyMoveElement(redMove));
      row.appendChild(historyMoveElement(blackMove));
      elements.historyList.appendChild(row);
    }
    elements.historyList.scrollTop = elements.historyList.scrollHeight;
  }

  function historyMoveElement(move) {
    const item = document.createElement('span');
    item.className = 'history-move';
    if (!move) return item;
    item.dataset.color = move.color;
    const dot = document.createElement('i');
    const text = document.createElement('span');
    text.textContent = move.notation;
    item.append(dot, text);
    if (move.captured) {
      const suffix = document.createElement('em');
      suffix.textContent = '吃';
      item.appendChild(suffix);
    }
    return item;
  }

  function renderPanels(game) {
    elements.waitingPanel.hidden = game.phase !== 'waiting';
    elements.finishedPanel.hidden = game.phase !== 'finished';
    const showDecision = game.phase === 'playing' && game.drawOffer && game.drawOffer !== session.color;
    elements.drawRequestPanel.hidden = !showDecision;
    elements.playingActions.hidden = game.phase !== 'playing' || showDecision;

    if (game.phase === 'playing') {
      const offeredByMe = game.drawOffer === session.color;
      elements.drawButton.disabled = offeredByMe || session.submitting;
      elements.drawButton.textContent = offeredByMe ? '已求和，等回应' : '求和';
      elements.drawRequestText.textContent = `${COLORS[game.drawOffer] || '对方'}想和棋`;
    }

    if (game.phase === 'finished') {
      elements.finishedTitle.textContent = game.winner ? `${COLORS[game.winner]}胜` : '握手言和';
      if (game.winner === session.color) elements.finishedText.textContent = '下得漂亮。再来一局，看看能不能连下一城。';
      else if (game.winner) elements.finishedText.textContent = '这一局先记下，调整一下，再来一局。';
      else elements.finishedText.textContent = '双方言和。再来一局，分个高下。';

      const voted = game.rematchVotes.includes(session.color);
      elements.rematchButton.disabled = voted || session.submitting;
      elements.rematchButton.textContent = voted ? '已准备，等对方' : '再来一局';
    }
  }

  async function postAction(action, body = {}) {
    if (session.submitting || !session.state) return;
    session.submitting = true;
    renderPanels(session.state.game);
    try {
      const result = await api(`/api/rooms/${session.roomId}/${action}`, {
        method: 'POST',
        body: { token: session.token, expectedRevision: session.state.revision, ...body },
      });
      session.submitting = false;
      applyState(result.state);
    } catch (error) {
      if (error.code === 'STATE_CHANGED') {
        await syncState(true);
        showToast('棋局状态刚刚发生变化');
      } else {
        showToast(error.message);
      }
    } finally {
      session.submitting = false;
      if (session.state) renderPanels(session.state.game);
    }
  }

  function openInviteModal() {
    if (!session.roomId) return;
    elements.inviteRoomCode.textContent = session.roomId;
    elements.inviteLinkInput.value = roomUrl(session.roomId);
    elements.inviteModal.hidden = false;
    window.setTimeout(() => elements.shareButton.focus(), 50);
  }

  function closeInviteModal() {
    elements.inviteModal.hidden = true;
  }

  async function copyInviteLink() {
    const value = elements.inviteLinkInput.value;
    let copied = false;
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(value);
        copied = true;
      } catch {}
    }
    if (!copied) {
      elements.inviteLinkInput.focus();
      elements.inviteLinkInput.select();
      try { copied = document.execCommand('copy'); } catch {}
    }
    showToast(copied ? '邀请链接已复制，去微信粘贴发送吧' : '请长按链接手动复制');
    if (copied) closeInviteModal();
  }

  async function shareInvite() {
    const url = elements.inviteLinkInput.value;
    const shareData = {
      title: '弈友象棋',
      text: `我在「弈友象棋」开了一局，房间号 ${session.roomId}。点开链接就能执黑和我下棋。`,
      url,
    };
    if (navigator.share && !isLocalHost()) {
      try {
        await navigator.share(shareData);
        return;
      } catch (error) {
        if (error && error.name === 'AbortError') return;
      }
    }
    await copyInviteLink();
    if (isLocalHost()) showToast('已复制链接。当前是本机地址，部署到公网后才能发给朋友');
  }

  function handleLocation(options = {}) {
    const roomId = normalizeRoomCode(new URLSearchParams(location.search).get('room'));
    if (!roomId) {
      showLanding();
      return;
    }
    if (!/^\d{4}$/.test(roomId)) {
      showLanding();
      showError('房间号应为 4 位数字。');
      return;
    }
    enterRoom(roomId, options);
  }

  function bindEvents() {
    elements.createButton.addEventListener('click', createRoom);
    elements.joinForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const roomId = normalizeRoomCode(elements.roomCodeInput.value);
      if (!/^\d{4}$/.test(roomId)) {
        showError('请输入 4 位数字房间号。');
        elements.roomCodeInput.focus();
        return;
      }
      clearError();
      setUrlRoom(roomId, false);
      enterRoom(roomId);
    });
    elements.roomCodeInput.addEventListener('input', () => {
      elements.roomCodeInput.value = normalizeRoomCode(elements.roomCodeInput.value);
      clearError();
    });
    elements.homeButton.addEventListener('click', leaveToLanding);
    elements.inviteButton.addEventListener('click', openInviteModal);
    elements.copyLinkButton.addEventListener('click', copyInviteLink);
    elements.shareButton.addEventListener('click', shareInvite);
    elements.inviteLinkInput.addEventListener('focus', () => elements.inviteLinkInput.select());
    document.querySelectorAll('[data-close-modal]').forEach((button) => button.addEventListener('click', closeInviteModal));

    elements.boardSurface.addEventListener('click', (event) => {
      if (event.target.closest('.piece') || !elements.boardBanner.hidden) return;
      const square = nearestIntersection(event);
      if (square) handleSquareClick(square.file, square.rank);
    });

    elements.drawButton.addEventListener('click', () => postAction('draw', { drawAction: 'offer' }));
    elements.acceptDrawButton.addEventListener('click', () => postAction('draw', { drawAction: 'accept' }));
    elements.declineDrawButton.addEventListener('click', () => postAction('draw', { drawAction: 'decline' }));
    elements.resignButton.addEventListener('click', () => {
      if (window.confirm('确定认输吗？认输后本局会直接结束。')) postAction('resign');
    });
    elements.rematchButton.addEventListener('click', () => postAction('rematch'));

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !elements.inviteModal.hidden) closeInviteModal();
    });
    window.addEventListener('popstate', () => handleLocation({ fromPop: true }));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && session.roomId) syncState(true);
    });
  }

  function initialize() {
    const localOnly = isLocalHost();
    elements.localWarning.hidden = !localOnly;
    elements.browserWarning.hidden = !localOnly;
    elements.modalLocalWarning.hidden = !localOnly;
    bindEvents();

    session.pollTimer = window.setInterval(() => {
      if (session.roomId && session.token) syncState(true);
    }, POLL_INTERVAL);

    handleLocation();
  }

  initialize();
})();
