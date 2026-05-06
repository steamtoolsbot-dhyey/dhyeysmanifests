const { ipcRenderer } = require('electron');

// --- DOM ELEMENTS ---
const loginScreen = document.getElementById('login-screen');
const mainApp = document.getElementById('main-app');
const loginBtn = document.getElementById('login-btn');
const logoutBtn = document.getElementById('logout-btn');

const userAvatar = document.getElementById('user-avatar');
const userName = document.getElementById('user-name');
const eliteBadge = document.getElementById('elite-badge');
const dbDot = document.getElementById('db-dot');
const dbText = document.getElementById('db-text');

let currentUserData = null;
let allVaultGames = []; 

// --- 1. TAB NAVIGATION ---
const navButtons = document.querySelectorAll('.nav-btn');
const tabContents = document.querySelectorAll('.tab-content');

function switchTab(tabId) {
    navButtons.forEach(b => b.classList.remove('active'));
    tabContents.forEach(t => t.classList.remove('active'));
    document.querySelector(`[data-target="${tabId}"]`).classList.add('active');
    document.getElementById(tabId).classList.add('active');
    
    if (tabId === 'tab-vault' && allVaultGames.length === 0) {
        document.getElementById('vault-search').value = '';
        loadVaultGames();
    }
}

navButtons.forEach(btn => btn.addEventListener('click', (e) => switchTab(e.currentTarget.getAttribute('data-target'))));

// --- 2. AUTH & STATUS FLOW ---
function unlockApp(userData) {
    currentUserData = userData;
    loginScreen.style.display = 'none';
    mainApp.style.display = 'flex';
    userAvatar.src = userData.avatar;
    userName.innerText = userData.username;
    eliteBadge.style.display = userData.isElite ? 'block' : 'none';
    loadSteamPaths();
}

function lockApp() {
    localStorage.removeItem('steamtools_user');
    currentUserData = null;
    loginScreen.style.display = 'flex';
    mainApp.style.display = 'none';
    loginBtn.innerHTML = `Login with Discord`; 
}

const savedUser = localStorage.getItem('steamtools_user');
if (savedUser) unlockApp(JSON.parse(savedUser));

loginBtn.addEventListener('click', () => { loginBtn.innerHTML = "Waiting for browser..."; ipcRenderer.invoke('login-discord'); });
logoutBtn.addEventListener('click', lockApp);
ipcRenderer.on('auth-success', (event, userData) => { localStorage.setItem('steamtools_user', JSON.stringify(userData)); unlockApp(userData); });

ipcRenderer.on('db-status', (event, status) => {
    if (status === 'connected') { 
        dbDot.classList.add('online'); 
        dbText.innerText = 'Online'; 
        dbText.style.color = 'var(--success)'; 
    }
});

// NEW: Auto-Update Status Listener
ipcRenderer.on('update-status', (event, message) => {
    dbDot.style.background = 'var(--accent-hover)';
    dbDot.style.boxShadow = '0 0 8px var(--accent-hover)';
    dbText.innerText = message;
    dbText.style.color = 'var(--accent-hover)';
});

// --- 3. STEAM PATHS ---
let cachedPaths = [];
async function loadSteamPaths() {
    cachedPaths = await ipcRenderer.invoke('get-steam-paths');
    const pathSelects = [document.getElementById('steam-paths'), document.getElementById('detail-steam-path')];
    
    pathSelects.forEach(select => {
        select.innerHTML = '';
        if (cachedPaths.length === 0) {
            select.innerHTML = '<option>No Steam installation found</option>';
        } else {
            cachedPaths.forEach(p => { const o = document.createElement('option'); o.text = p; o.value = p; select.add(o); });
        }
    });
}

// --- 4. VAULT & GLOBAL SEARCH ---
function renderVault(games) {
    const grid = document.getElementById('vault-grid');
    grid.innerHTML = '';
    
    if (games.length === 0) {
        grid.innerHTML = '<p style="color: var(--text-muted); grid-column: 1 / -1; text-align: center;">No games found in the global database.</p>';
        return;
    }

    games.forEach(game => {
        const card = document.createElement('div');
        card.className = 'game-card';
        card.innerHTML = `
            <img src="${game.image}" onerror="this.src='https://via.placeholder.com/300x150/151821/45a29e?text=${game.appId}'">
            <div class="info">
                <h4>${game.name}</h4>
                <p>App ID: ${game.appId}</p>
            </div>
        `;
        card.addEventListener('click', () => openGameDetails(game));
        grid.appendChild(card);
    });
}

async function loadVaultGames() {
    document.getElementById('vault-grid').innerHTML = '<p style="color: var(--text-muted); grid-column: 1 / -1; text-align: center;">Fetching GitHub Repository Front Page...</p>';
    allVaultGames = await ipcRenderer.invoke('get-vault-games');
    renderVault(allVaultGames);
}

let searchTimeout = null;
document.getElementById('vault-search').addEventListener('input', (e) => {
    const term = e.target.value.trim();
    clearTimeout(searchTimeout);
    
    if (term === '') {
        renderVault(allVaultGames);
        return;
    }

    searchTimeout = setTimeout(async () => {
        document.getElementById('vault-grid').innerHTML = '<p style="color: var(--accent-hover); font-weight: bold; grid-column: 1 / -1; text-align: center;">🔍 Searching global Steam Database (66,000+ Games)...</p>';
        const results = await ipcRenderer.invoke('search-games', term);
        renderVault(results);
    }, 500); 
});

// --- 5. GAME DETAILS MODAL ---
const detailsModal = document.getElementById('game-details-modal');
let currentDetailAppId = null;

async function openGameDetails(game) {
    currentDetailAppId = game.appId;
    document.getElementById('detail-title').innerText = game.name;
    document.getElementById('detail-appid').innerText = `Steam App ID: ${game.appId}`;
    document.getElementById('detail-desc').innerText = "Fetching description from Steam Store...";
    document.getElementById('detail-status').innerText = "";
    document.getElementById('detail-status').className = "";
    document.getElementById('detail-remaining').innerText = "";
    document.getElementById('detail-img').style.display = 'none';
    
    detailsModal.style.display = 'flex';

    const details = await ipcRenderer.invoke('get-game-details', game.appId);
    if (details) {
        document.getElementById('detail-img').src = details.header_image;
        document.getElementById('detail-img').style.display = 'block';
        document.getElementById('detail-desc').innerHTML = details.short_description; 
    } else {
        document.getElementById('detail-desc').innerText = "No detailed description available. Ready for injection.";
    }
}

document.getElementById('close-details-btn').addEventListener('click', () => detailsModal.style.display = 'none');

// --- 6. REQUEST GAME MODAL ---
const requestModal = document.getElementById('request-modal');
const reqStatus = document.getElementById('request-status');
const reqInput = document.getElementById('request-app-id');
const submitReqBtn = document.getElementById('submit-request-btn');

document.getElementById('request-btn').addEventListener('click', () => {
    reqInput.value = '';
    reqStatus.innerText = '';
    reqStatus.className = 'limit-text';
    requestModal.style.display = 'flex';
});

document.getElementById('close-request-btn').addEventListener('click', () => requestModal.style.display = 'none');

submitReqBtn.addEventListener('click', async () => {
    const appId = reqInput.value.trim();
    if (!appId || isNaN(appId)) {
        reqStatus.innerText = "⚠️ Please enter a valid numeric App ID.";
        reqStatus.className = 'limit-text error-text';
        return;
    }

    if (allVaultGames.some(game => game.appId === appId)) {
        reqStatus.innerText = "❌ This game is already hosted in the Vault!";
        reqStatus.className = 'limit-text error-text';
        return;
    }

    submitReqBtn.disabled = true;
    submitReqBtn.innerText = "Sending...";
    reqStatus.innerText = "Pinging Discord Servers...";
    reqStatus.className = 'limit-text';

    const response = await ipcRenderer.invoke('send-game-request', { 
        appId, 
        userId: currentUserData.id, 
        username: currentUserData.username 
    });

    if (response.success) {
        reqStatus.innerText = response.message;
        reqStatus.className = 'limit-text success-text';
        setTimeout(() => { requestModal.style.display = 'none'; }, 2000);
    } else {
        reqStatus.innerText = response.message;
        reqStatus.className = 'limit-text error-text';
    }

    submitReqBtn.disabled = false;
    submitReqBtn.innerText = "Submit Request";
});

// --- 7. INJECTION ENGINE ---
async function runInjection(appId, steamPath, statusElement, btnElement, remainingElement) {
    if (!appId || isNaN(appId)) { statusElement.innerText = "⚠️ Invalid App ID."; statusElement.className = "error-text"; return; }
    if (steamPath.includes('Detecting') || steamPath.includes('No Steam')) { statusElement.innerText = "⚠️ Select a valid Steam path."; statusElement.className = "error-text"; return; }

    btnElement.disabled = true;
    remainingElement.innerText = ""; 
    const oldText = btnElement.innerText;
    btnElement.innerText = "INJECTING...";
    statusElement.innerText = "⏳ Pinging Generative APIs and routing files...";
    statusElement.className = "";

    const response = await ipcRenderer.invoke('generate-lua', { appId, steamPath, userId: currentUserData.id, isElite: currentUserData.isElite });

    if (response.success) {
        statusElement.innerText = response.message;
        statusElement.className = "success-text";
        
        if (response.remaining !== undefined) {
            if (response.remaining === "Unlimited") {
                remainingElement.innerText = "⚡ Unlimited generations active.";
            } else {
                remainingElement.innerText = `📉 You have ${response.remaining} generations remaining today.`;
            }
        }

        document.getElementById('game-details-modal').style.display = 'none'; 
        document.getElementById('restart-modal').style.display = 'flex'; 
    } else {
        statusElement.innerText = response.message;
        statusElement.className = "error-text";
    }

    btnElement.disabled = false;
    btnElement.innerText = oldText;
}

document.getElementById('generate-btn').addEventListener('click', () => {
    runInjection(document.getElementById('app-id').value.trim(), document.getElementById('steam-paths').value, document.getElementById('gen-status'), document.getElementById('generate-btn'), document.getElementById('gen-remaining'));
});
document.getElementById('detail-inject-btn').addEventListener('click', () => {
    runInjection(currentDetailAppId, document.getElementById('detail-steam-path').value, document.getElementById('detail-status'), document.getElementById('detail-inject-btn'), document.getElementById('detail-remaining'));
});

// --- 8. RESTART MODAL ---
document.getElementById('btn-restart-later').addEventListener('click', () => document.getElementById('restart-modal').style.display = 'none');
document.getElementById('btn-restart-now').addEventListener('click', async () => {
    const btnNow = document.getElementById('btn-restart-now');
    btnNow.innerText = "Killing Steam Processes...";
    btnNow.disabled = true;
    await ipcRenderer.invoke('restart-steam');
    document.getElementById('restart-modal').style.display = 'none';
    btnNow.innerText = "Restart Steam Now";
    btnNow.disabled = false;
});

// --- 9. THEME ENGINE & SETTINGS ---
const themeSelector = document.getElementById('theme-selector');

function applyTheme(themeName) {
    document.body.className = ''; 
    if (themeName !== 'default') {
        document.body.classList.add(`theme-${themeName}`);
    }
    localStorage.setItem('steamtools_theme', themeName);
    themeSelector.value = themeName;
}

const savedTheme = localStorage.getItem('steamtools_theme') || 'default';
applyTheme(savedTheme);

themeSelector.addEventListener('change', (e) => {
    applyTheme(e.target.value);
});