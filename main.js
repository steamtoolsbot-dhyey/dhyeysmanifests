const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const { app, BrowserWindow, ipcMain, shell } = require('electron');
const fs = require('fs');
const { execSync } = require('child_process');
const express = require('express');
const axios = require('axios');
const { Sequelize, DataTypes, Op } = require('sequelize');
const AdmZip = require('adm-zip');
const https = require('https');
const { autoUpdater } = require('electron-updater'); // <--- AUTO UPDATER ADDED

// ==========================================
// 0. SECURITY & NETWORK BYPASS
// ==========================================
app.commandLine.appendSwitch('ignore-certificate-errors');
app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
    event.preventDefault(); callback(true);
});

const secureAgent = new https.Agent({ rejectUnauthorized: false });

const spoofedHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'application/json'
};

const offlineGameDB = {
    "730": "Counter-Strike 2", "271590": "Grand Theft Auto V", "1091500": "Cyberpunk 2077",
    "570": "Dota 2", "1172470": "Apex Legends", "1938090": "Call of Duty", "252490": "Rust"
};

// ==========================================
// 1. DATABASE CONNECTION
// ==========================================
const sequelize = new Sequelize(process.env.DATABASE_URL, {
    dialect: 'postgres', logging: false, dialectOptions: { ssl: { require: true, rejectUnauthorized: false } }
});

const EliteSub = sequelize.define('EliteSub', { userId: { type: DataTypes.STRING, unique: true, primaryKey: true }, expiresAt: DataTypes.BIGINT });
const BotConfig = sequelize.define('BotConfig', { id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true }, limitEnabled: { type: DataTypes.BOOLEAN, defaultValue: false } });
const UserLimit = sequelize.define('UserLimit', { userId: { type: DataTypes.STRING, unique: true, primaryKey: true }, uses: { type: DataTypes.ARRAY(DataTypes.BIGINT), defaultValue: [] } });

let mainWindow;

// ==========================================
// 2. DISCORD AUTH SERVER
// ==========================================
const authApp = express();
authApp.get('/auth/discord/callback', async (req, res) => {
    const code = req.query.code;
    if (!code) return res.send('❌ No code provided.');
    try {
        const tokenResponse = await axios.post('https://discord.com/api/oauth2/token', new URLSearchParams({
            client_id: process.env.DISCORD_CLIENT_ID, client_secret: process.env.DISCORD_CLIENT_SECRET, grant_type: 'authorization_code', code: code, redirect_uri: process.env.DISCORD_REDIRECT_URI
        }).toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, httpsAgent: secureAgent });

        const userResponse = await axios.get('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${tokenResponse.data.access_token}` }, httpsAgent: secureAgent });
        const userData = userResponse.data;

        const eliteRecord = await EliteSub.findOne({ where: { userId: userData.id, expiresAt: { [Op.gt]: Date.now() } } });
        if (mainWindow) mainWindow.webContents.send('auth-success', { id: userData.id, username: userData.username, avatar: `https://cdn.discordapp.com/avatars/${userData.id}/${userData.avatar}.png`, isElite: !!eliteRecord });
        res.send('✅ Login successful! You can close this browser tab.');
    } catch (error) { res.send('❌ Login failed.'); }
});
authApp.listen(53134, () => console.log('🛡️ Auth Server listening on 53134'));

// ==========================================
// 3. STEAM PATH RESOLVER
// ==========================================
function getSteamLibraries() {
    let libraries = [];
    try {
        const regOutput = execSync('reg query HKCU\\Software\\Valve\\Steam /v SteamPath').toString();
        const match = regOutput.match(/SteamPath\s+REG_SZ\s+(.+)/i);
        if (match && match[1]) {
            const mainPath = path.normalize(match[1].trim()); libraries.push(mainPath);
            const vdfPath = path.join(mainPath, 'steamapps', 'libraryfolders.vdf');
            if (fs.existsSync(vdfPath)) {
                const vdfContent = fs.readFileSync(vdfPath, 'utf8'); const pathRegex = /"path"\s+"([^"]+)"/g; let vdfMatch;
                while ((vdfMatch = pathRegex.exec(vdfContent)) !== null) {
                    const extraLibrary = path.normalize(vdfMatch[1].replace(/\\\\/g, '\\'));
                    if (!libraries.includes(extraLibrary)) libraries.push(extraLibrary);
                }
            }
        }
    } catch (error) {} return libraries;
}

// ==========================================
// 4. VAULT FETCHER & GLOBAL SEARCH
// ==========================================
ipcMain.handle('get-vault-games', async () => {
    try {
        const githubPat = process.env.GITHUB_PAT;
        if (!githubPat) return [];

        let ghData = null;
        try {
            const ghRes = await axios.get('https://api.github.com/repos/steamtoolsbot-dhyey/filebase/contents/', {
                headers: { 'Authorization': `token ${githubPat}`, 'Accept': 'application/vnd.github.v3+json', ...spoofedHeaders },
                httpsAgent: secureAgent, timeout: 10000
            });
            ghData = ghRes.data;
        } catch (e) {
            const proxyUrl = 'https://corsproxy.io/?url=' + encodeURIComponent('https://api.github.com/repos/steamtoolsbot-dhyey/filebase/contents/');
            const proxyRes = await axios.get(proxyUrl, { headers: { 'Authorization': `token ${githubPat}` }, httpsAgent: secureAgent, timeout: 15000 });
            ghData = proxyRes.data;
        }

        if (!ghData || !Array.isArray(ghData)) {
            return Object.keys(offlineGameDB).map(id => ({ appId: id, name: offlineGameDB[id], image: `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/header.jpg` }));
        }

        const appIds = [...new Set(ghData.map(file => { const match = file.name.match(/(\d+)/); return match ? match[1] : null; }).filter(Boolean))];

        const vaultGames = await Promise.all(appIds.map(async (id) => {
            let finalName = offlineGameDB[id];
            if (!finalName) {
                try {
                    const res = await axios.get(`https://store.steampowered.com/api/appdetails?appids=${id}`, { headers: spoofedHeaders, httpsAgent: secureAgent, timeout: 5000 });
                    if (res.data[id] && res.data[id].success) finalName = res.data[id].data.name;
                } catch (e) { 
                    try {
                        const spy = await axios.get(`https://steamspy.com/api.php?request=appdetails&appid=${id}`, { httpsAgent: secureAgent, timeout: 5000 });
                        if (spy.data && spy.data.name) finalName = spy.data.name;
                    } catch (e2) {}
                }
            }
            return { appId: id, name: finalName || `Unknown Game (${id})`, image: `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/header.jpg` };
        }));

        return vaultGames;
    } catch (err) { return []; }
});

ipcMain.handle('search-games', async (event, query) => {
    try {
        const targetUrl = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(query)}&l=english&cc=US`;
        let data = null;
        try {
            const res = await axios.get(targetUrl, { headers: spoofedHeaders, httpsAgent: secureAgent, timeout: 8000 });
            data = res.data;
        } catch (e) {
            const proxyUrl = `https://corsproxy.io/?url=${encodeURIComponent(targetUrl)}`;
            const proxyRes = await axios.get(proxyUrl, { headers: spoofedHeaders, httpsAgent: secureAgent, timeout: 12000 });
            data = proxyRes.data;
        }
        if (data && data.items) {
            return data.items.map(item => ({ appId: item.id.toString(), name: item.name, image: `https://cdn.cloudflare.steamstatic.com/steam/apps/${item.id}/header.jpg` }));
        }
        return [];
    } catch (err) { return []; }
});

ipcMain.handle('get-game-details', async (event, appId) => {
    try {
        let data = null;
        try {
            const res = await axios.get(`https://store.steampowered.com/api/appdetails?appids=${appId}`, { headers: spoofedHeaders, httpsAgent: secureAgent, timeout: 8000 });
            if (res.data[appId].success) data = res.data[appId].data;
        } catch (e) {
            const proxyUrl = 'https://corsproxy.io/?url=' + encodeURIComponent(`https://store.steampowered.com/api/appdetails?appids=${appId}`);
            const res = await axios.get(proxyUrl, { httpsAgent: secureAgent, timeout: 10000 });
            if (res.data[appId].success) data = res.data[appId].data;
        }
        if (data) { data.header_image = `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/header.jpg`; return data; }
        return null;
    } catch (error) { return null; }
});

// ==========================================
// 5. GENERATOR & RATE LIMIT ENFORCER
// ==========================================
ipcMain.handle('generate-lua', async (event, { appId, steamPath, userId, isElite }) => {
    try {
        let config = await BotConfig.findOne();
        let limitRecord = null;
        let remainingGens = "Unlimited"; 
        
        if (config && config.limitEnabled && !isElite) {
            const limitCount = 10; const limitHours = 24; const cutoff = Date.now() - (limitHours * 60 * 60 * 1000);
            limitRecord = await UserLimit.findOne({ where: { userId } });
            if (!limitRecord) limitRecord = await UserLimit.create({ userId, uses: [] });
            limitRecord.uses = limitRecord.uses.filter(ts => ts > cutoff);
            
            if (limitRecord.uses.length >= limitCount) {
                const remainingMs = Math.min(...limitRecord.uses) + (limitHours * 60 * 60 * 1000) - Date.now();
                const hrs = Math.floor(remainingMs / (1000 * 60 * 60));
                const mins = Math.floor((remainingMs % (1000 * 60 * 60)) / (1000 * 60));
                return { success: false, message: `⏳ Daily Limit Reached (10/10)! Try again in ${hrs}h ${mins}m.`, remaining: 0 };
            }
            remainingGens = limitCount - (limitRecord.uses.length + 1); 
        }

        const gameGenKey = process.env.GAMEGEN_KEY;
        if (!gameGenKey) return { success: false, message: "❌ API Key Missing in .env!" };
        const gamegenHeaders = { 'X-API-Key': gameGenKey, 'Authorization': `Bearer ${gameGenKey}`, 'User-Agent': 'SteamToolsLauncher/1.0', 'Accept': 'application/json', 'Content-Type': 'application/json' };
        
        const ggRes = await axios.get(`https://gamegen.lol/api/${gameGenKey}/generate/${appId}`, { headers: gamegenHeaders, timeout: 15000, httpsAgent: secureAgent });
        
        if (ggRes.data?.success && ggRes.data?.manifest?.downloadUrl) {
            const dlRes = await axios.get(ggRes.data.manifest.downloadUrl, { responseType: 'arraybuffer', httpsAgent: secureAgent });
            try {
                const zip = new AdmZip(dlRes.data);
                const manifestTarget = path.join(steamPath, 'depotcache'); 
                const luaTarget = path.join(steamPath, 'config', 'stplug-in'); 
                
                if (!fs.existsSync(manifestTarget)) fs.mkdirSync(manifestTarget, { recursive: true });
                if (!fs.existsSync(luaTarget)) fs.mkdirSync(luaTarget, { recursive: true });
                
                zip.getEntries().forEach((zipEntry) => {
                    if (!zipEntry.isDirectory) {
                        const fileName = zipEntry.entryName.toLowerCase();
                        if (fileName.endsWith('.manifest')) zip.extractEntryTo(zipEntry.entryName, manifestTarget, false, true);
                        else if (fileName.endsWith('.lua')) zip.extractEntryTo(zipEntry.entryName, luaTarget, false, true);
                    }
                });
                
                if (limitRecord && config && config.limitEnabled && !isElite) { limitRecord.uses = [...limitRecord.uses, Date.now()]; await limitRecord.save(); }
                return { success: true, message: `✅ Injected successfully!`, remaining: remainingGens };
            } catch (unzipError) { return { success: false, message: `❌ Failed to inject. Make sure Steam is closed.` }; }
        } else { return { success: false, message: "❌ Game not found in API database." }; }
    } catch (error) { return { success: false, message: `❌ API Error: Check App ID or Server Status.` }; }
});

// ==========================================
// 6. BOT API WEBHOOK INTEGRATION
// ==========================================
ipcMain.handle('send-game-request', async (event, { appId, userId, username }) => {
    try {
        const botApiUrl = process.env.BOT_API_URL;
        const appSecret = process.env.APP_SECRET;
        if (!botApiUrl || !appSecret) return { success: false, message: "❌ Bot configuration missing in .env!" };

        let gameName = "Unknown Title";
        let bannerUrl = `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/header.jpg`;
        
        try {
            const res = await axios.get(`https://store.steampowered.com/api/appdetails?appids=${appId}`, { headers: spoofedHeaders, httpsAgent: secureAgent, timeout: 5000 });
            if (res.data[appId] && res.data[appId].success) { gameName = res.data[appId].data.name; }
        } catch (e) {}

        const payload = { appId, userId, username, gameName, bannerUrl };

        await axios.post(`${botApiUrl}/api/request-game`, payload, {
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${appSecret}` },
            timeout: 60000 
        });

        return { success: true, message: "✅ Request sent to the team successfully!" };
    } catch (error) { return { success: false, message: "❌ Failed to reach the Discord Bot." }; }
});

// ==========================================
// 7. EXTERNAL LINKS & RESTART
// ==========================================
ipcMain.handle('restart-steam', async () => {
    try {
        try { execSync('taskkill /F /IM steam.exe', { stdio: 'ignore' }); } catch (e) {}
        await new Promise(resolve => setTimeout(resolve, 2000));
        shell.openExternal('steam://open/main'); return { success: true };
    } catch (error) { return { success: false }; }
});
ipcMain.handle('get-steam-paths', () => getSteamLibraries());

function createWindow() {
    mainWindow = new BrowserWindow({ width: 1200, height: 800, minWidth: 1000, minHeight: 700, backgroundColor: '#0a0a0c', autoHideMenuBar: true, webPreferences: { nodeIntegration: true, contextIsolation: false } });
    mainWindow.loadFile('index.html');
    sequelize.authenticate().then(() => mainWindow.webContents.send('db-status', 'connected')).catch(() => {});
}

app.whenReady().then(() => { 
    createWindow(); 
    
    // --- AUTO UPDATER ENGINE ---
    try {
        autoUpdater.checkForUpdatesAndNotify();
        
        autoUpdater.on('update-available', () => {
            if (mainWindow) mainWindow.webContents.send('update-status', 'Update found! Downloading...');
        });

        autoUpdater.on('update-downloaded', () => {
            if (mainWindow) mainWindow.webContents.send('update-status', 'Installing update in 3s...');
            setTimeout(() => { autoUpdater.quitAndInstall(false, true); }, 3000);
        });
    } catch (e) {
        console.error("Auto-updater failed to start", e);
    }

    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); }); 
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
ipcMain.handle('login-discord', () => { shell.openExternal(`https://discord.com/api/oauth2/authorize?client_id=${process.env.DISCORD_CLIENT_ID}&redirect_uri=${encodeURIComponent(process.env.DISCORD_REDIRECT_URI)}&response_type=code&scope=identify`); });