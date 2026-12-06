const GAME_DURATION = 60;
const RANKING_LIMIT = 15;

const SCORE_BY_DROP_INTERVAL = {
    3500: 1,   // 入门
    2600: 2,   // 上手
    1750: 3,   // 简单
    1100: 4,   // 中等
    900: 5,    // 赵老师
    700: 5,    // 困难
    600: 5,    // 团子老师
    500: 5     // 地狱
};

// 中英符号映射表
const symbolMap = {
    '，': ',',
    '。': '.',
    '；': ';',
    '：': ':',
    '‘': "'",
    '’': "'",
    '“': '"',
    '”': '"',
    '"': '"',
    '、': '\\',
    '【': '[',
    '】': ']',
    '-': '-',
    '=': '='
};

// 难度解锁规则：困难及以上需登录，且前一档达到满分的 50% 才解锁
const DIFFICULTY_RULES = [
    { value: 3500, score: 1, name: '入门',   needLogin: false },
    { value: 2600, score: 2, name: '上手',   needLogin: false },
    { value: 1750, score: 3, name: '简单',   needLogin: false },
    { value: 1100, score: 4, name: '中等',   needLogin: true },
    { value: 900,  score: 5, name: '赵老师', needLogin: true },
    { value: 700,  score: 5, name: '困难',   needLogin: true },
    { value: 600,  score: 5, name: '团子老师', needLogin: true },
    { value: 500,  score: 5, name: '地狱',   needLogin: true }
];

function fullScoreOf(rule) {
    // 60 秒内理论最多生成的球数 × 每球加分
    return Math.floor(60000 / rule.value) * rule.score;
}

// 把原始得分归一化到 0~300（得分 / 满分 × 300），让不同难度可横向比较
function normalizeScore(interval, rawScore) {
    const rule = DIFFICULTY_RULES.find((r) => r.value === interval);
    if (!rule) return Math.max(0, Math.min(300, Math.round(rawScore)));
    const full = fullScoreOf(rule);
    if (full <= 0) return 0;
    return Math.max(0, Math.min(300, Math.round((rawScore * 300) / full)));
}

function loadBestScores() {
    try { return JSON.parse(localStorage.getItem('py_best') || '{}'); } catch (e) { return {}; }
}

function recordBest(interval, score) {
    const best = loadBestScores();
    if (!best[interval] || score > best[interval]) {
        best[interval] = score;
        localStorage.setItem('py_best', JSON.stringify(best));
    }
}

// 最高可玩的难度索引：逐档看「前一档是否达到 150 分」，取最高的满足档。
// 这样只要某一档解锁，它以下的所有难度都一并解锁（不会出现「困难能玩、赵老师反而锁着」）。
function highestUnlockedIdx() {
    const user = window.PyAuth ? window.PyAuth.getUser() : null;
    if (!user) return 2; // 未登录只能玩 入门/上手/简单（索引 0~2）
    let highest = 2;
    for (let i = 3; i < DIFFICULTY_RULES.length; i++) {
        const prev = DIFFICULTY_RULES[i - 1];
        const best = loadBestScores()[prev.value] || 0;
        if (best >= 150) highest = i;
    }
    return highest;
}

function isLevelUnlocked(idx) {
    const rule = DIFFICULTY_RULES[idx];
    if (!rule) return false;
    if (!rule.needLogin) return true;
    return idx <= highestUnlockedIdx();
}

function levelLockedMessage(idx) {
    const rule = DIFFICULTY_RULES[idx];
    if (!rule.needLogin) return '';
    const user = window.PyAuth ? window.PyAuth.getUser() : null;
    if (!user) return '中等及以上难度需要登录后解锁，先登录吧';
    const prev = DIFFICULTY_RULES[idx - 1];
    if (!prev) return '';
    return `需要先在「${prev.name}」达到 150 分（满分 300 的 50%）才能解锁「${rule.name}」`;
}

const letterArr = [
    "a", "b", "c", "d", "e", "f", "g", "h",
    "i", "j", "k", "l", "m", "n", "o", "p", "q", "r", "s", "t",
    "u", "v", "w", "x", "y", "z", ";", "'", "/", "[", "]", "\\", "=",
    "-", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", ",", "."
];

// 打错字的扣分（按难度递增；漏球固定 -1 不变）
const PENALTY_BY_DROP_INTERVAL = {
    3500: 1,   // 入门
    2600: 1,   // 上手
    1750: 1,   // 简单
    1100: 2,   // 中等
    900: 3,    // 赵老师
    700: 3,    // 困难
    600: 3,    // 团子老师
    500: 3     // 地狱
};

// 前 3 档（入门/上手/简单）只用字母和数字，不生成特殊符号球
const simpleLetterArr = letterArr.filter((c) => /^[a-z0-9]$/.test(c));

const supportedKeys = new Set([
    ...letterArr,
    ...Object.keys(symbolMap),
    ...Object.values(symbolMap)
]);

const CHINESE_NAME_PATTERN = /^[\u4e00-\u9fff]+$/;

const elements = {
    score: document.getElementById("score"),
    time: document.getElementById("time"),
    cover: document.querySelector(".cover"),
    ready: document.querySelector(".ready"),
    countdowns: document.querySelectorAll(".countdown"),
    difficultyButtons: document.querySelectorAll(".difficult"),
    rankButton: document.getElementById("rank_btn"),
    rankModal: document.getElementById("rank_modal"),
    rankCloseButton: document.querySelector("#rank_modal .close_btn"),
    rankList: document.getElementById("rank_list"),
    rankListRecent: document.getElementById("rank_list_recent"),
    scoreFeedback: document.getElementById("score_feedback"),
    scoreFeedbackList: document.getElementById("score_feedback_list"),
    mascotBubble: document.getElementById("mascot_bubble"),
    gameMascot: document.querySelector(".game_mascot")
};

const gameState = {
    timeLeft: GAME_DURATION,
    score: 0,
    dropInterval: 1750,
    isStarting: false,
    isRunning: false,
    session: 0,
    timers: {
        clock: null,
        spawner: null,
        mascot: null
    },
    circles: new Map()
};

function init() {
    document.body.classList.add("menu_screen");

    elements.difficultyButtons.forEach((button) => {
        button.addEventListener("click", handleDifficultyClick);
    });

    document.addEventListener("keydown", handleKeyDown);

    elements.rankButton.addEventListener("click", function () {
        loadRankings();
        elements.rankModal.classList.remove("hidden");
    });

    elements.rankCloseButton.addEventListener("click", function () {
        elements.rankModal.classList.add("hidden");
    });

    elements.rankModal.addEventListener("click", function (e) {
        if (e.target === elements.rankModal) {
            elements.rankModal.classList.add("hidden");
        }
    });

    // 旧版本最佳分是原始分（非 0~300），升级后清一次
    if (!localStorage.getItem('py_best_v2')) {
        localStorage.removeItem('py_best');
        localStorage.setItem('py_best_v2', '1');
    }

    // 难度锁定状态（登录/成绩变化后刷新）
    function refreshDifficultyLocks() {
        elements.difficultyButtons.forEach((btn) => {
            const interval = Number(btn.dataset.value);
            const idx = DIFFICULTY_RULES.findIndex((rule) => rule.value === interval);
            if (idx < 0) return;
            const unlocked = isLevelUnlocked(idx);
            btn.classList.toggle("locked", !unlocked);
            btn.title = unlocked ? "" : levelLockedMessage(idx);
        });
    }
    window.refreshDifficultyLocks = refreshDifficultyLocks;
    refreshDifficultyLocks();

    // 统一认证 UI（Casdoor）
    const auth = window.PyAuth;
    const loginBtn = document.getElementById("login_btn");
    const logoutBtn = document.getElementById("logout_btn");
    const userLabel = document.getElementById("user_label");
    function refreshAuthUI() {
        const user = auth ? auth.getUser() : null;
        if (!loginBtn || !logoutBtn || !userLabel) return;
        const registerBtn = document.getElementById("register_btn");
        if (user) {
            loginBtn.style.display = "none";
            if (registerBtn) registerBtn.style.display = "none";
            logoutBtn.style.display = "";
            userLabel.style.display = "";
            userLabel.textContent = user.name;
        } else {
            loginBtn.style.display = "";
            if (registerBtn) registerBtn.style.display = "";
            logoutBtn.style.display = "none";
            userLabel.style.display = "none";
        }
        updateLogoutLabel();
    }
    if (auth) {
        if (loginBtn) loginBtn.addEventListener("click", function () {
            auth.login();
            if (window.switchAuthTab) window.switchAuthTab(false);
        });
        if (logoutBtn) logoutBtn.addEventListener("click", function () {
            // 游戏进行中：「退出」先退出本局，不退出登录
            if (gameState.isStarting || gameState.isRunning) {
                quitGame();
                return;
            }
            auth.logout();
        });
    }
    window.refreshAuthUI = function () {
        refreshAuthUI();
        refreshDifficultyLocks();
    };

    // 站内登录弹窗
    const loginModal = document.getElementById("login_modal");
    const loginSubmit = document.getElementById("login_submit");
    const loginClose = document.getElementById("login_close");
    const loginPassword = document.getElementById("login_password");
    if (loginSubmit && window.PyLogin) {
        loginSubmit.addEventListener("click", function () { window.PyLogin.submit(); });
    }
    if (loginPassword) {
        loginPassword.addEventListener("keydown", function (e) {
            if (e.key === "Enter" && window.PyLogin) window.PyLogin.submit();
        });
    }
    if (loginClose && loginModal) {
        loginClose.addEventListener("click", function () { loginModal.classList.add("hidden"); });
    }
    if (loginModal) {
        loginModal.addEventListener("click", function (e) {
            if (e.target === loginModal) loginModal.classList.add("hidden");
        });
    }
    // 登录/注册页签
    const tabLogin = document.getElementById("tab_login");
    const tabRegister = document.getElementById("tab_register");
    const loginForm = document.getElementById("login_form");
    const registerForm = document.getElementById("register_form");
    function switchTab(showRegister) {
        if (!loginForm || !registerForm) return;
        loginForm.classList.toggle("hidden", showRegister);
        registerForm.classList.toggle("hidden", !showRegister);
        if (tabLogin) tabLogin.classList.toggle("active", !showRegister);
        if (tabRegister) tabRegister.classList.toggle("active", showRegister);
        const le = document.getElementById("login_err");
        const re = document.getElementById("reg_err");
        if (le) le.textContent = "";
        if (re) re.textContent = "";
    }
    const toRegister = document.getElementById("to_register");
    const toLogin = document.getElementById("to_login");
    if (toRegister) toRegister.addEventListener("click", function () { switchTab(true); });
    if (toLogin) toLogin.addEventListener("click", function () { switchTab(false); });
    window.switchAuthTab = switchTab;
    const registerBtn = document.getElementById("register_btn");
    if (registerBtn) {
        registerBtn.addEventListener("click", function () {
            if (auth) auth.login();
            if (window.switchAuthTab) window.switchAuthTab(true);
        });
    }
    const registerSubmit = document.getElementById("register_submit");
    if (registerSubmit && window.PyRegister) {
        registerSubmit.addEventListener("click", function () { window.PyRegister.submit(); });
    }
    refreshAuthUI();
}

function handleDifficultyClick(e) {
    if (gameState.isStarting || gameState.isRunning) {
        return;
    }

    const selectedInterval = Number(e.currentTarget.dataset.value);
    if (!Number.isFinite(selectedInterval)) {
        return;
    }

    const difficultyIdx = DIFFICULTY_RULES.findIndex((rule) => rule.value === selectedInterval);
    if (difficultyIdx >= 0 && !isLevelUnlocked(difficultyIdx)) {
        alert(levelLockedMessage(difficultyIdx));
        return;
    }

    gameState.dropInterval = selectedInterval;
    gameState.isStarting = true;
    gameState.session += 1;
    const session = gameState.session;
    document.body.classList.remove("menu_screen");
    document.body.classList.add("game_screen");
    elements.cover.classList.add("anime2");

    setTimeout(function () { countdown(session); }, 500);
}

// 游戏开始前的倒计时（session 令牌失效即中止，防止退出后又被拉进游戏）
function countdown(session) {
    if (session !== gameState.session) return;
    setTimeout(function () {
        if (session !== gameState.session) return;
        elements.ready.classList.add("anime2");

        elements.countdowns.forEach((countdownEle, index) => {
            setTimeout(function () {
                if (session !== gameState.session) return;
                countdownEle.classList.add("anime2");
            }, 1000 * (index + 1));
        });

        const lastCountdown = elements.countdowns[elements.countdowns.length - 1];
        lastCountdown.addEventListener("animationend", function () {
            if (session !== gameState.session) return;
            setTimeout(function () {
                if (session !== gameState.session) return;
                startGame();
            }, 500);
        }, { once: true });
    }, 500);
}

// 开始游戏
function startGame() {
    if (!gameState.isStarting) return; // 已退出本局
    gameState.isStarting = false;
    gameState.isRunning = true;
    updateLogoutLabel();
    gameState.timeLeft = GAME_DURATION;
    gameState.score = 0;
    renderScore();
    renderTime();

    createCircle(1);

    gameState.timers.clock = setInterval(function () {
        gameState.timeLeft--;
        renderTime();

        if (gameState.timeLeft === 0) {
            endGame();
        }
    }, 1000);

    gameState.timers.spawner = setInterval(function () {
        createCircle(1);
    }, gameState.dropInterval);
}

function clearGameTimers() {
    clearInterval(gameState.timers.clock);
    clearInterval(gameState.timers.spawner);
    clearTimeout(gameState.timers.mascot);
    gameState.timers.clock = null;
    gameState.timers.spawner = null;
    gameState.timers.mascot = null;
}

function resetGameToMenu() {
    gameState.session += 1; // 作废未执行的倒计时回调
    gameState.isStarting = false;
    gameState.isRunning = false;
    gameState.timeLeft = GAME_DURATION;
    gameState.score = 0;

    clearGameTimers();
    cleanupCircles();
    renderScore();
    renderTime();

    elements.cover.classList.remove("anime2");
    elements.ready.classList.remove("anime2");
    elements.countdowns.forEach((countdownEle) => {
        countdownEle.classList.remove("anime2");
    });

    elements.scoreFeedbackList.textContent = "";
    elements.gameMascot.classList.remove("active", "good", "bad");
    elements.mascotBubble.textContent = "准备接球！";
    document.body.classList.remove("game_screen");
    document.body.classList.add("menu_screen");
    updateLogoutLabel();
}

// 退出按钮文案：游戏中显示「退出游戏」，菜单显示「退出」
function updateLogoutLabel() {
    const btn = document.getElementById("logout_btn");
    if (!btn) return;
    const inGame = gameState.isStarting || gameState.isRunning;
    btn.textContent = inGame ? "退出游戏" : "退出";
}

// 游戏中退出本局：回菜单，不退出登录，本局成绩不记录
function quitGame() {
    resetGameToMenu();
    if (window.PyAuth && window.PyAuth.getUser()) {
        alert("已退出本局，本局成绩不记录。");
    }
}

function renderScore() {
    elements.score.textContent = normalizeScore(gameState.dropInterval, gameState.score);
}

function renderTime() {
    elements.time.textContent = gameState.timeLeft;
}

function addScore(value) {
    if (value !== 0) {
        showScoreFeedback(value);
    }

    gameState.score = Math.max(0, gameState.score + value);
    renderScore();
}

function showScoreFeedback(value) {
    const feedbackItem = document.createElement("div");
    const isPositive = value > 0;

    feedbackItem.className = `score_feedback_item ${isPositive ? "plus" : "minus"}`;
    feedbackItem.textContent = `${isPositive ? "+" : ""}${value}`;
    elements.scoreFeedbackList.appendChild(feedbackItem);
    showMascotFeedback(value);

    feedbackItem.addEventListener("animationend", function () {
        feedbackItem.remove();
    }, { once: true });
}

function showMascotFeedback(value) {
    const isPositive = value > 0;
    const message = isPositive ? `太棒了！+${value}` : "别急，稳住！-1";

    elements.mascotBubble.textContent = message;
    elements.gameMascot.classList.remove("active", "good", "bad");

    requestAnimationFrame(function () {
        elements.gameMascot.classList.add("active", isPositive ? "good" : "bad");
    });

    clearTimeout(gameState.timers.mascot);
    gameState.timers.mascot = setTimeout(function () {
        elements.gameMascot.classList.remove("active", "good", "bad");
    }, 1500);
}

function getCircleRadius() {
    return Math.max(18, Math.min(42, document.body.clientHeight / 12 - 20));
}

// 生成小球
function createCircle(num) {
    for (let i = 0; i < num; i++) {
        const radius = getCircleRadius();
        const randomX = Math.floor(Math.random() * (document.body.clientWidth - radius * 2)) + radius;
        const randomY = Math.random() * 2 + radius;
        const earlyLevel = gameState.dropInterval >= 1750;
        const letterPool = earlyLevel ? simpleLetterArr : letterArr;
        const randomLetter = letterPool[Math.floor(Math.random() * letterPool.length)];

        addCircle({
            radius,
            position: {
                x: randomX,
                y: randomY
            },
            color: {
                r: Math.floor(Math.random() * 255),
                g: Math.floor(Math.random() * 255),
                b: Math.floor(Math.random() * 255)
            },
            letter: randomLetter
        });
    }
}

// 放置小球
function addCircle({ radius, position: { x, y }, color: { r, g, b }, letter }) {
    const circle = document.createElement("div");
    const speed = Math.random() + 1;

    circle.classList.add("circle", "anime1");
    circle.style.width = 2 * radius + "px";
    circle.style.height = 2 * radius + "px";
    circle.style.left = (x - radius) + "px";
    circle.style.top = (y - radius) + "px";
    circle.style.backgroundColor = `rgb(${r},${g},${b})`;
    circle.textContent = letter.toUpperCase();
    circle.dataset.letter = letter.toLowerCase();
    circle.style.fontSize = radius + "px";
    circle.style.lineHeight = 2 * radius + "px";

    document.body.appendChild(circle);
    gameState.circles.set(circle, { frameId: null, radius, speed });

    circle.addEventListener("animationend", function (e) {
        if (e.animationName === "appear" && gameState.isRunning) {
            startDropdown(circle);
        }

        if (e.animationName === "disappear") {
            removeCircle(circle);
        }
    });
}

// 小球下落
function startDropdown(circle) {
    const circleState = gameState.circles.get(circle);
    if (!circleState) {
        return;
    }

    circle.style.top = parseInt(circle.style.top, 10) + circleState.speed + "px";

    if (parseInt(circle.style.top, 10) < document.body.clientHeight - circleState.radius * 2 + 10) {
        circleState.frameId = requestAnimationFrame(function () {
            startDropdown(circle);
        });
        return;
    }

    if (!circle.dataset.get) {
        addScore(-(PENALTY_BY_DROP_INTERVAL[gameState.dropInterval] || 1));
    }

    dismissCircle(circle);
}

function dismissCircle(circle) {
    stopCircleAnimation(circle);
    circle.classList.remove("anime1");
    circle.classList.add("anime2");
}

function stopCircleAnimation(circle) {
    const circleState = gameState.circles.get(circle);
    if (circleState && circleState.frameId !== null) {
        cancelAnimationFrame(circleState.frameId);
        circleState.frameId = null;
    }
}

function removeCircle(circle) {
    stopCircleAnimation(circle);
    gameState.circles.delete(circle);

    if (circle.parentNode) {
        circle.parentNode.removeChild(circle);
    }
}

function cleanupCircles() {
    Array.from(gameState.circles.keys()).forEach(removeCircle);
}

function normalizeInputKey(key) {
    const inputKey = key.toLowerCase();
    return symbolMap[inputKey] || inputKey;
}

function handleKeyDown(e) {
    if (!gameState.isRunning) {
        return;
    }

    const inputKey = normalizeInputKey(e.key);
    if (!supportedKeys.has(inputKey)) {
        return;
    }

    e.preventDefault();

    const matchedCircle = Array.from(gameState.circles.keys()).find((circle) => {
        return circle.dataset.letter === inputKey && !circle.dataset.get;
    });

    if (matchedCircle) {
        matchedCircle.dataset.get = "true";
        addScore(SCORE_BY_DROP_INTERVAL[gameState.dropInterval] || 1);
        dismissCircle(matchedCircle);
        return;
    }

    addScore(-(PENALTY_BY_DROP_INTERVAL[gameState.dropInterval] || 1));
}

// 加载排行榜（总榜 + 最近一个月）
function loadRankings() {
    fetch('/getRankings')
        .then(response => response.json())
        .then(data => {
            if (!data.success) {
                renderRankMessage(elements.rankList, '暂无排行榜数据');
                renderRankMessage(elements.rankListRecent, '最近一个月暂无成绩');
                return;
            }

            displayRankings(elements.rankList, data.rankings, '暂无排行榜数据');
            displayRankings(elements.rankListRecent, data.recentRankings, '最近一个月暂无成绩');
        })
        .catch(error => {
            console.error('加载排行榜失败:', error);
            renderRankMessage(elements.rankList, '加载失败');
            renderRankMessage(elements.rankListRecent, '加载失败');
        });
}

function renderRankMessage(listElement, message) {
    listElement.textContent = '';

    const rankItem = document.createElement('div');
    rankItem.className = 'rank_item rank_empty';
    rankItem.textContent = message;
    listElement.appendChild(rankItem);
}

// 显示单个榜单
function displayRankings(listElement, rankings, emptyMessage) {
    listElement.textContent = '';

    if (!Array.isArray(rankings) || rankings.length === 0) {
        renderRankMessage(listElement, emptyMessage);
        return;
    }

    rankings.slice(0, RANKING_LIMIT).forEach((item, index) => {
        const rankItem = document.createElement('div');
        const rankIndex = document.createElement('span');
        const rankName = document.createElement('span');
        const rankDate = document.createElement('span');
        const rankScore = document.createElement('span');

        rankItem.className = 'rank_item';
        rankIndex.className = 'rank_index';
        rankName.className = 'rank_name';
        rankDate.className = 'rank_date';
        rankScore.className = 'rank_score';

        rankIndex.textContent = index + 1;
        rankName.textContent = item.name;
        rankDate.textContent = item.date || '';
        rankScore.textContent = `${item.score}分`;

        rankItem.append(rankIndex, rankName, rankDate, rankScore);
        listElement.appendChild(rankItem);
    });
}

// 游戏结束函数
function endGame() {
    if (!gameState.isRunning) {
        return;
    }

    gameState.isRunning = false;
    updateLogoutLabel();
    clearGameTimers();
    cleanupCircles();

    const finalScore = normalizeScore(gameState.dropInterval, gameState.score);
    alert("时间到！游戏结束!");
    alert(`您的得分为 ${finalScore} 分，再接再厉！`);

    recordBest(gameState.dropInterval, finalScore);
    if (window.refreshDifficultyLocks) window.refreshDifficultyLocks();

    const user = window.PyAuth ? window.PyAuth.getUser() : null;
    if (!user) {
        if (window.PyAuth && confirm("登录后才能把成绩记入排行榜，现在去登录吗？")) {
            window.PyAuth.login();
        } else {
            resetGameToMenu();
        }
        return;
    }

    // 登录后先判断能否上榜，再询问是否上榜
    fetch('/getRankings')
        .then((response) => response.json())
        .then((data) => {
            const rankings = Array.isArray(data.rankings) ? data.rankings : [];
            const limit = RANKING_LIMIT;
            const last = rankings.length >= limit ? rankings[limit - 1].score : 0;
            const canRank = rankings.length < limit || finalScore > last;
            if (!canRank) {
                alert(`你的成绩 ${finalScore} 分暂未进入排行榜前 ${limit} 名，继续加油！`);
                resetGameToMenu();
                return;
            }
            if (confirm(`你的成绩 ${finalScore} 分可以进入排行榜前 ${limit} 名，要上榜吗？`)) {
                saveScore(gameState.score);
            } else {
                resetGameToMenu();
            }
        })
        .catch(() => {
            // 排行榜获取失败时不阻塞，直接提交
            saveScore(gameState.score);
        });
}

// 保存分数（需要登录，成绩与账号绑定）
function saveScore(score) {
    const token = window.PyAuth ? window.PyAuth.getToken() : '';
    if (!token) {
        alert("请先登录后再提交成绩。");
        resetGameToMenu();
        return;
    }

    const rule = DIFFICULTY_RULES.find((r) => r.value === gameState.dropInterval);
    const difficulty = rule ? rule.name : '';

    fetch('/saveScore', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({ score: normalizeScore(gameState.dropInterval, score), difficulty })
    })
    .then(response => {
        if (response.status === 401) {
            alert("登录已失效，请重新登录。");
            if (window.PyAuth) window.PyAuth.logout();
            return null;
        }
        return response.json();
    })
    .then(data => {
        if (data && data.success) {
            alert("成绩已保存！感谢您的参与！");
            loadRankings();
        } else if (data) {
            alert("保存失败，请稍后重试。");
        }
        resetGameToMenu();
    })
    .catch(error => {
        console.error('保存分数失败:', error);
        alert("网络错误，成绩未能保存。");
        resetGameToMenu();
    });
}

init();
