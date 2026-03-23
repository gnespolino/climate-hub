// ===== Climate Hub Dashboard - Dark Glassmorphism Edition =====

let ws = null;
let wsReconnectTimer = null;
let cachedDevices = [];
let temperatureDebounceTimers = {};
let deviceCooldowns = {};  // {deviceId: timestamp} - prevents WS updates after commands
const COOLDOWN_MS = 5000;
const THEME_STORAGE_KEY = 'climate-hub-theme';
const PALETTE_STORAGE_KEY = 'climate-hub-palette';
const DEFAULT_THEME = 'light';
const DEFAULT_PALETTE = 'sand';
let stickyLayoutObserver = null;
let weatherPopoverInitialized = false;
let tempsPopoverInitialized = false;

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

document.addEventListener('DOMContentLoaded', () => {
    initAppearanceControls();
    initStickyLayoutObserver();
    updateStickyLayoutMetrics();
    requestAnimationFrame(() => {
        updateStickyLayoutMetrics();
        requestAnimationFrame(updateStickyLayoutMetrics);
    });
    refreshDevices();
    connectWebSocket();
    fetchWeather();
});

window.addEventListener('resize', updateStickyLayoutMetrics);
window.addEventListener('load', updateStickyLayoutMetrics);

// ===== WebSocket =====

function connectWebSocket() {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${location.host}/ws`;
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
        console.log('WS connected');
        setWsStatus(true);
        if (wsReconnectTimer) { clearInterval(wsReconnectTimer); wsReconnectTimer = null; }
    };

    ws.onmessage = (event) => {
        try {
            const msg = JSON.parse(event.data);
            if (msg.type === 'initial_state' && msg.devices) {
                cachedDevices = msg.devices;
                renderDevices(cachedDevices);
                hideLoading();
            } else if (msg.type === 'device_update' && msg.device) {
                // Skip update if device is in cooldown (prevents glitch after commands)
                if (isInCooldown(msg.device.endpointId)) {
                    console.log(`Skipping WS update for ${msg.device.friendlyName} (cooldown)`);
                    return;
                }
                updateCachedDevice(msg.device);
                updateSingleDeviceCard(msg.device);
            } else {
                refreshDevices();
            }
        } catch (e) {
            console.warn('WS parse error:', e);
            refreshDevices();
        }
    };

    ws.onclose = () => {
        console.log('WS disconnected');
        setWsStatus(false);
        ws = null;
        if (!wsReconnectTimer) wsReconnectTimer = setInterval(connectWebSocket, 5000);
    };

    ws.onerror = () => ws.close();
}

function setWsStatus(connected) {
    const el = document.getElementById('ws-status');
    if (el) el.classList.toggle('connected', connected);
}

// ===== Cooldown System =====

function startCooldown(deviceId) {
    deviceCooldowns[deviceId] = Date.now();
    // Add visual indicator
    const card = findCardElement(deviceId);
    if (card) {
        card.classList.remove('cooldown');
        void card.offsetWidth; // force reflow
        card.classList.add('cooldown');
        setTimeout(() => card.classList.remove('cooldown'), COOLDOWN_MS);
    }
}

function isInCooldown(deviceId) {
    const ts = deviceCooldowns[deviceId];
    if (!ts) return false;
    if (Date.now() - ts < COOLDOWN_MS) return true;
    delete deviceCooldowns[deviceId];
    return false;
}

// ===== Data Fetching =====

async function refreshDevices() {
    try {
        const r = await fetch('/devices');
        if (!r.ok) throw new Error('Failed to fetch devices');
        const data = await r.json();
        cachedDevices = data.devices;
        renderDevices(cachedDevices);
        hideLoading();
        hideError();
    } catch (e) {
        showError(e.message);
        hideLoading();
    }
}

function hideLoading() { document.getElementById('loading')?.classList.add('hidden'); }
function hideError() { document.getElementById('error-container')?.classList.add('hidden'); }

function updateCachedDevice(device) {
    const i = cachedDevices.findIndex(d => d.endpointId === device.endpointId);
    if (i !== -1) {
        const c = cachedDevices[i];
        cachedDevices[i] = {
            ...c, ...device,
            targetTemperature: device.targetTemperature ?? c.targetTemperature,
            ambientTemperature: device.ambientTemperature ?? c.ambientTemperature,
            mode: device.mode || c.mode,
            fanSpeed: device.fanSpeed || c.fanSpeed,
            verticalSwing: device.verticalSwing ?? c.verticalSwing,
            horizontalSwing: device.horizontalSwing ?? c.horizontalSwing,
            params: Object.keys(device.params || {}).length > 0 ? device.params : c.params
        };
    } else {
        cachedDevices.push(device);
    }
}

// ===== Rendering =====

function renderDevices(devices) {
    const el = document.getElementById('devices-container');
    const empty = document.getElementById('devices-empty');
    const caption = document.getElementById('devices-caption');

    refreshDashboardMeta(devices);

    if (!devices.length) {
        el.innerHTML = '';
        empty?.classList.remove('hidden');
        if (caption) caption.textContent = 'Nessun climatizzatore connesso al momento.';
        return;
    }

    empty?.classList.add('hidden');
    if (caption) caption.textContent = `${devices.length} dispositivi disponibili con aggiornamento in tempo reale.`;
    el.innerHTML = devices.map(d => createDeviceCard(d)).join('');
    // Initialize all noUiSliders
    devices.forEach(d => initTempSlider(d));
}

function updateSingleDeviceCard(device) {
    const card = findCardElement(device.endpointId);
    if (card) {
        // Destroy existing noUiSlider to prevent memory leaks
        const sliderEl = document.getElementById(`slider-${device.endpointId}`);
        if (sliderEl?.noUiSlider) sliderEl.noUiSlider.destroy();

        const wrapper = card.parentElement || card;
        const tmp = document.createElement('div');
        tmp.innerHTML = createDeviceCard(device);
        wrapper.replaceWith(tmp.firstElementChild);
        initTempSlider(device);
    } else {
        renderDevices(cachedDevices);
    }
    refreshDashboardMeta(cachedDevices);
}

function findCardElement(deviceId) {
    return document.querySelector(`.device-card[data-id="${deviceId}"]`);
}

function renderDeviceSummaryStrip(devices) {
    const strip = document.getElementById('device-summary-strip');
    if (!strip) return;

    if (!devices.length) {
        strip.innerHTML = '';
        strip.classList.add('hidden');
        updateStickyLayoutMetrics();
        return;
    }

    strip.innerHTML = devices.map((device) => createDeviceSummaryChip(device)).join('');
    strip.classList.remove('hidden');
    updateStickyLayoutMetrics();
}

function createDeviceSummaryChip(device) {
    const isOnline = device.isOnline;
    const isOn = device.params?.pwr === 1;
    const cached = cachedDevices.find(d => d.endpointId === device.endpointId);
    const currentMode = normalizeMode(device.mode || cached?.mode);
    const targetTemp = device.targetTemperature ?? cached?.targetTemperature ?? '--';
    const ambientTemp = device.ambientTemperature ?? cached?.ambientTemperature ?? '--';
    const summaryClass = !isOnline ? 'summary-offline' : (isOn ? `summary-on mode-${currentMode}` : 'summary-off');
    const valueLabel = isOn
        ? `${targetTemp}°C`
        : `${ambientTemp !== '--' ? `${ambientTemp}°C` : '--'}`;
    const descriptor = !isOnline ? 'Offline' : (isOn ? 'Impostata' : 'Ambiente');
    const safeName = escapeHtml(device.friendlyName);
    const safeId = escapeHtml(device.endpointId);

    return `
        <button class="device-summary-chip ${summaryClass}" type="button" onclick="scrollToDevice('${safeId}')">
            <span class="device-summary-name">${safeName}</span>
            <span class="device-summary-state">${!isOnline ? 'Offline' : (isOn ? 'Attivo' : 'Spento')}</span>
            <span class="device-summary-value">${valueLabel}</span>
            <span class="device-summary-descriptor">${descriptor}</span>
        </button>
    `;
}

function scrollToDevice(deviceId) {
    const target = findCardElement(deviceId);
    if (!target) return;
    const stickyOffset = getStickyStackHeight();
    const targetY = target.getBoundingClientRect().top + window.scrollY - stickyOffset - 12;
    window.scrollTo({ top: Math.max(0, targetY), behavior: 'smooth' });
}

function updateStickyLayoutMetrics() {
    const root = document.documentElement;
    const topbar = document.querySelector('.topbar');
    const summaryStrip = document.getElementById('device-summary-strip');
    const topbarHeight = topbar?.offsetHeight || 0;
    const summaryHeight = summaryStrip && !summaryStrip.classList.contains('hidden') ? summaryStrip.offsetHeight : 0;

    root.style.setProperty('--topbar-height', `${topbarHeight}px`);
    root.style.setProperty('--summary-strip-height', `${summaryHeight}px`);
    root.style.setProperty('--sticky-stack-height', `${topbarHeight + summaryHeight}px`);
}

function getStickyStackHeight() {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--sticky-stack-height').trim();
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? parsed : 0;
}

function initStickyLayoutObserver() {
    if (stickyLayoutObserver || typeof ResizeObserver === 'undefined') return;
    stickyLayoutObserver = new ResizeObserver(() => updateStickyLayoutMetrics());

    const topbar = document.querySelector('.topbar');
    const summaryStrip = document.getElementById('device-summary-strip');

    if (topbar) stickyLayoutObserver.observe(topbar);
    if (summaryStrip) stickyLayoutObserver.observe(summaryStrip);

    window.addEventListener('beforeunload', () => stickyLayoutObserver?.disconnect(), { once: true });
}

// Normalize backend mode names (Cooling→cool, Heating→heat, etc.)
function normalizeMode(mode) {
    if (!mode) return 'auto';
    const map = { cooling: 'cool', heating: 'heat', dry: 'dry', fan: 'fan', auto: 'auto',
                  cool: 'cool', heat: 'heat' };
    return map[mode.toLowerCase()] || mode.toLowerCase();
}

function createDeviceCard(device) {
    const isOnline = device.isOnline;
    const isOn = device.params?.pwr === 1;
    const cached = cachedDevices.find(d => d.endpointId === device.endpointId);

    const targetTemp = device.targetTemperature ?? cached?.targetTemperature ?? '--';
    const ambientTemp = device.ambientTemperature ?? cached?.ambientTemperature ?? '--';
    const currentMode = normalizeMode(device.mode || cached?.mode);
    const currentFan = device.fanSpeed || cached?.fanSpeed || 'Auto';

    const cardClass = !isOnline ? 'device-offline' : (!isOn ? 'device-off' : `mode-${currentMode}`);
    const modeLabel = modeDisplayName(currentMode);
    const ambientLabel = ambientTemp !== '--' ? `${ambientTemp}°C` : '--';
    const fanLabel = currentFan === 'Medium' ? 'Mid' : currentFan;

    const disabled = !isOnline ? 'disabled' : '';

    const safeName = escapeHtml(device.friendlyName);
    const safeId = escapeHtml(device.endpointId);
    const safeType = escapeHtml(device.deviceType || 'unknown');
    const safeLastUpdated = escapeHtml(device.lastUpdated || 'Ora');

    return `
    <div class="device-card-wrap">
        <div class="device-card ${cardClass}" data-id="${safeId}" data-device-type="${safeType}">
            <div class="card-head">
                <div class="device-title-wrap">
                    <h3 title="${safeName}">${safeName}</h3>
                    <p>${isOnline ? 'Controllo disponibile' : 'Unità non raggiungibile'}</p>
                </div>
                <div class="card-head-actions">
                    ${!isOnline ? '<span class="status-badge status-offline">Offline</span>' : ''}
                    <button class="power-switch ${isOn ? 'is-on' : 'is-off'}"
                        type="button"
                        role="switch"
                        aria-checked="${isOn ? 'true' : 'false'}"
                        aria-label="${isOn ? 'Spegni dispositivo' : 'Accendi dispositivo'}"
                        onclick="togglePower('${safeId}', ${!isOn})" ${disabled}>
                        <span class="power-switch-track">
                            <span class="power-switch-thumb">
                                <i class="fa-solid fa-power-off"></i>
                            </span>
                        </span>
                    </button>
                </div>
            </div>

            <div class="device-overview">
                <div class="temp-main">
                    <span class="temp-value" id="tv-${safeId}">${targetTemp}</span>
                    <span class="temp-unit">°C</span>
                </div>
                <div class="meta-pills">
                    <div class="meta-pill"><i class="fa-solid fa-house-chimney-window"></i>${ambientLabel}</div>
                    <div class="meta-pill"><i class="fa-solid fa-sliders"></i>${modeLabel}</div>
                </div>
            </div>

            <div class="temp-context">
                <div class="context-card">
                    <span class="context-label">Ambiente</span>
                    <span class="context-value">${ambientLabel}</span>
                </div>
                <div class="context-card">
                    <span class="context-label">Ventola</span>
                    <span class="context-value">${fanLabel}</span>
                </div>
                <div class="context-card">
                    <span class="context-label">Ultimo sync</span>
                    <span class="context-value">${safeLastUpdated}</span>
                </div>
            </div>

            <div class="temp-slider-wrap">
                <div class="slider-head">
                    <span class="slider-label">Temperatura target</span>
                    <span class="slider-hint">Scorri per regolare</span>
                </div>
                <div id="slider-${safeId}" class="temp-slider"></div>
                <div class="temp-range-labels"><span>16°</span><span>23°</span><span>30°</span></div>
            </div>

            <div class="controls">
                <div class="control-group">
                    <div class="group-head">
                        <span class="group-title">Modalità</span>
                        <span class="group-value">${modeLabel}</span>
                    </div>
                    <div class="mode-row">
                        ${renderModeButtons(device.endpointId, currentMode, disabled)}
                    </div>
                </div>

                <div class="control-group">
                    <div class="group-head">
                        <span class="group-title">Velocità ventola</span>
                        <span class="group-value">${fanLabel}</span>
                    </div>
                    <div class="fan-row">
                        ${renderFanButtons(device.endpointId, currentFan, disabled)}
                    </div>
                </div>

                <div class="control-group">
                    <div class="group-head">
                        <span class="group-title">Oscillazione</span>
                        <span class="group-value">${renderSwingState(device)}</span>
                    </div>
                    <div class="swing-row">
                        <button class="swing-btn ${device.verticalSwing ? 'active' : ''}"
                            onclick="toggleSwing('${safeId}', 'vertical', ${!device.verticalSwing})" ${disabled}>
                            <i class="fa-solid fa-arrows-up-down"></i> Verticale
                        </button>
                        <button class="swing-btn ${device.horizontalSwing ? 'active' : ''}"
                            onclick="toggleSwing('${safeId}', 'horizontal', ${!device.horizontalSwing})" ${disabled}>
                            <i class="fa-solid fa-arrows-left-right"></i> Orizzontale
                        </button>
                    </div>
                </div>
            </div>

            <div class="card-foot">Endpoint: ${safeId}</div>
        </div>
    </div>`;
}

function modeDisplayName(mode) {
    const labels = { cool: 'Raffrescamento', heat: 'Riscaldamento', dry: 'Deumidificazione', fan: 'Ventilazione', auto: 'Automatico' };
    return labels[mode] || 'Automatico';
}

function renderSwingState(device) {
    const active = [];
    if (device.verticalSwing) active.push('Verticale');
    if (device.horizontalSwing) active.push('Orizzontale');
    return active.length ? active.join(' + ') : 'Off';
}

function renderModeButtons(deviceId, currentMode, disabled) {
    const modes = [
        { val: 'cool', icon: 'snowflake', label: 'Freddo' },
        { val: 'heat', icon: 'fire', label: 'Caldo' },
        { val: 'dry',  icon: 'droplet', label: 'Secco' },
        { val: 'fan',  icon: 'fan', label: 'Ventola' },
        { val: 'auto', icon: 'wand-magic-sparkles', label: 'Auto' },
    ];
    return modes.map(m => `
        <button class="mode-btn ${currentMode === m.val ? 'active' : ''}" data-mode="${m.val}"
            onclick="setMode('${deviceId}', '${m.val}')" ${disabled}>
            <i class="fa-solid fa-${m.icon}"></i>
            <span>${m.label}</span>
        </button>
    `).join('');
}

function renderFanButtons(deviceId, currentFan, disabled) {
    const fans = [
        { label: 'Auto', value: 'auto', icon: 'fa-wand-magic-sparkles' },
        { label: 'Low', value: 'low', icon: 'fa-wind', extra: 'fan-low' },
        { label: 'Mid', value: 'medium', icon: 'fa-wind', extra: 'fan-mid' },
        { label: 'High', value: 'high', icon: 'fa-wind', extra: 'fan-high' },
        { label: 'Turbo', value: 'turbo', icon: 'fa-tornado' },
        { label: 'Mute', value: 'mute', icon: 'fa-volume-xmark' },
    ];
    const currentNorm = currentFan === 'Medium' ? 'Mid' : currentFan;
    return fans.map(f => `
        <button class="fan-btn ${currentNorm === f.label ? 'active' : ''}"
            onclick="setFanSpeed('${deviceId}', '${f.value}')" ${disabled}>
            <i class="fa-solid ${f.icon} ${f.extra || ''}"></i>
            <span class="fan-btn-label">${f.label}</span>
        </button>
    `).join('');
}

// ===== Temperature Slider =====

function initTempSlider(device) {
    const el = document.getElementById(`slider-${device.endpointId}`);
    if (!el || el.noUiSlider) return;

    const isOnline = device.isOnline;
    const isOn = device.params?.pwr === 1;
    const temp = device.targetTemperature ?? 24;

    noUiSlider.create(el, {
        start: [temp],
        connect: [true, false],
        range: { min: 16, max: 30 },
        step: 1,
        tooltips: false,
    });

    if (!isOnline || !isOn) el.setAttribute('disabled', true);

    // Live update display while sliding
    el.noUiSlider.on('slide', (values) => {
        const v = Math.round(values[0]);
        const tv = document.getElementById(`tv-${device.endpointId}`);
        if (tv) tv.textContent = v;
    });

    // Send command on release
    el.noUiSlider.on('change', (values) => {
        const newTemp = Math.round(values[0]);
        setTemperature(device.endpointId, newTemp);
    });
}

function setTemperature(id, newTemp) {
    // Update cache
    const device = cachedDevices.find(d => d.endpointId === id);
    if (device) device.targetTemperature = newTemp;

    // Display already updated by slider 'slide' event
    startCooldown(id);

    // Debounce API call
    if (temperatureDebounceTimers[id]) clearTimeout(temperatureDebounceTimers[id]);
    temperatureDebounceTimers[id] = setTimeout(async () => {
        delete temperatureDebounceTimers[id];
        await sendCommand(id, 'temperature', { temperature: newTemp }, false);
    }, 600);
}

// ===== Optimistic UI Helper =====

function optimisticUpdate(id, changes) {
    const device = cachedDevices.find(d => d.endpointId === id);
    if (!device) return;
    Object.assign(device, changes);
    if (changes.params) device.params = { ...device.params, ...changes.params };
    startCooldown(id);
    updateSingleDeviceCard(device);
}

// ===== Commands =====

async function togglePower(id, on) {
    const device = cachedDevices.find(d => d.endpointId === id);
    optimisticUpdate(id, { params: { pwr: on ? 1 : 0 } });
    await sendCommand(id, 'power', { on }, false);
}

async function setMode(id, mode) {
    optimisticUpdate(id, { mode: mode });
    await sendCommand(id, 'mode', { mode }, false);
}

async function setFanSpeed(id, speed) {
    const displayMap = { auto: 'Auto', low: 'Low', medium: 'Medium', high: 'High', turbo: 'Turbo', mute: 'Mute' };
    optimisticUpdate(id, { fanSpeed: displayMap[speed] || speed });
    await sendCommand(id, 'fan', { speed }, false);
}

async function toggleSwing(id, direction, on) {
    const changes = direction === 'vertical' ? { verticalSwing: on } : { horizontalSwing: on };
    optimisticUpdate(id, changes);
    await sendCommand(id, 'swing', { direction, on }, false);
}

async function sendCommand(id, endpoint, payload, shouldRefresh = true) {
    try {
        const r = await fetch(`/devices/${id}/${endpoint}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!r.ok) {
            const err = await r.json();
            throw new Error(err.detail || 'Command failed');
        }
        showToast('Comando inviato');
        if (shouldRefresh) refreshDevices();
    } catch (e) {
        showToast(e.message, true);
        if (!shouldRefresh) refreshDevices();
    }
}

// ===== Toast =====

function showToast(msg, isError = false) {
    const c = document.getElementById('toast-container');
    const t = document.createElement('div');
    t.className = `toast-msg ${isError ? 'error' : ''}`;
    t.textContent = msg;
    c.appendChild(t);
    setTimeout(() => t.remove(), 3200);
}

// ===== Weather =====

let weatherForecast = null;
let ambientTempsSnapshot = [];

async function fetchWeather() {
    const el = document.getElementById('weather');
    try {
        const r = await fetch('https://api.open-meteo.com/v1/forecast?latitude=36.6271&longitude=-4.5403&current=temperature_2m,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=Europe/Madrid&forecast_days=6');
        const data = await r.json();
        const cur = data.current;
        const temp = Math.round(cur.temperature_2m);
        const icon = weatherIcon(cur.weather_code);
        const desc = weatherDesc(cur.weather_code);
        if (el) {
            el.innerHTML = `${icon} ${temp}°C ${desc}`;
            el.classList.remove('hidden');
            updateStickyLayoutMetrics();
        }
        // Store forecast for popover (skip today = index 0)
        if (data.daily) {
            weatherForecast = data.daily;
            initWeatherPopover();
        }
    } catch (e) {
        console.warn('Weather fetch failed:', e);
        if (el) {
            el.innerHTML = '';
            el.classList.add('hidden');
            updateStickyLayoutMetrics();
        }
    }
    setTimeout(fetchWeather, 15 * 60 * 1000);
}

function initWeatherPopover() {
    const trigger = document.getElementById('weather');
    const popover = document.getElementById('weather-popover');
    const wrap = document.querySelector('.weather-wrap');
    if (!trigger || !popover) return;

    if (!weatherPopoverInitialized) {
        trigger.style.cursor = 'pointer';
        trigger.onclick = () => {
            if (!weatherForecast) return;
            renderWeatherPopover(popover);
            popover.classList.remove('hidden');
        };

        wrap?.addEventListener('mouseleave', () => {
            popover.classList.add('hidden');
        });

        weatherPopoverInitialized = true;
    }
}

function renderWeatherPopover(popover) {
    if (!weatherForecast) return;
    const days = weatherForecast.time.slice(1, 6); // next 5 days
    const codes = weatherForecast.weather_code.slice(1, 6);
    const maxTemps = weatherForecast.temperature_2m_max.slice(1, 6);
    const minTemps = weatherForecast.temperature_2m_min.slice(1, 6);

    const dayNames = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];

    popover.innerHTML = `
        <div class="popover-title">Previsioni prossimi giorni</div>
        <div class="forecast-list">
            ${days.map((d, i) => {
                const date = new Date(d + 'T00:00:00');
                const dayName = dayNames[date.getDay()];
                const dayNum = date.getDate();
                return `<div class="forecast-row">
                    <span class="forecast-day">${dayName} ${dayNum}</span>
                    <span class="forecast-icon">${weatherIcon(codes[i])}</span>
                    <span class="forecast-desc">${weatherDesc(codes[i])}</span>
                    <span class="forecast-temps">
                        <span class="temp-hi">${Math.round(maxTemps[i])}°</span>
                        <span class="temp-lo">${Math.round(minTemps[i])}°</span>
                    </span>
                </div>`;
            }).join('')}
        </div>`;
}

function updateDashboardSummary(devices) {
    const ambientValues = devices
        .map(d => d.ambientTemperature)
        .filter(v => typeof v === 'number');
    const avgAmbient = ambientValues.length
        ? `${Math.round(ambientValues.reduce((sum, value) => sum + value, 0) / ambientValues.length)}°C`
        : '--';

    ambientTempsSnapshot = devices
        .filter(d => typeof d.ambientTemperature === 'number')
        .map(d => ({ friendlyName: d.friendlyName, ambientTemperature: d.ambientTemperature }));

    setText('stat-average', avgAmbient);
    initTempsPopover();
}

function initTempsPopover() {
    const trigger = document.getElementById('summary-metric-trigger');
    const popover = document.getElementById('temps-popover');
    const wrap = document.querySelector('.summary-metric-wrap');
    if (!trigger || !popover) return;

    if (!tempsPopoverInitialized) {
        trigger.style.cursor = 'pointer';
        trigger.onclick = () => {
            renderTempsPopover(popover);
            popover.classList.remove('hidden');
        };

        wrap?.addEventListener('mouseleave', () => {
            popover.classList.add('hidden');
        });

        tempsPopoverInitialized = true;
    }
}

function renderTempsPopover(popover) {
    const rows = ambientTempsSnapshot
        .map(d => `<div class="temp-detail-row">
            <span class="temp-detail-name">${escapeHtml(d.friendlyName.trim())}</span>
            <span class="temp-detail-value">${d.ambientTemperature}°C</span>
        </div>`).join('');

    popover.innerHTML = `
        <div class="popover-title">Temperatura per stanza</div>
        <div class="temp-detail-list">${rows || '<p class="popover-empty">Nessun dato disponibile</p>'}</div>`;
}

function refreshDashboardMeta(devices) {
    updateDashboardSummary(devices);
    renderDeviceSummaryStrip(devices);
}

function weatherIcon(code) {
    if (code === 0) return '<i class="fa-solid fa-sun" style="color:#fbbf24"></i>';
    if (code <= 3) return '<i class="fa-solid fa-cloud-sun" style="color:#94a3b8"></i>';
    if (code <= 48) return '<i class="fa-solid fa-smog" style="color:#94a3b8"></i>';
    if (code <= 67) return '<i class="fa-solid fa-cloud-rain" style="color:#38bdf8"></i>';
    if (code <= 77) return '<i class="fa-solid fa-snowflake" style="color:#a5b4fc"></i>';
    if (code <= 82) return '<i class="fa-solid fa-cloud-showers-heavy" style="color:#38bdf8"></i>';
    if (code <= 99) return '<i class="fa-solid fa-bolt" style="color:#fbbf24"></i>';
    return '<i class="fa-solid fa-cloud"></i>';
}

function weatherDesc(code) {
    if (code === 0) return 'Sereno';
    if (code <= 3) return 'Parz. nuvoloso';
    if (code <= 48) return 'Nebbia';
    if (code <= 55) return 'Pioggerella';
    if (code <= 67) return 'Pioggia';
    if (code <= 77) return 'Neve';
    if (code <= 82) return 'Acquazzoni';
    if (code <= 99) return 'Temporale';
    return '';
}

// ===== Error =====

function showError(msg) {
    const el = document.getElementById('error-container');
    document.getElementById('error-message').textContent = msg;
    el.classList.remove('hidden');
}


function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
}

// ===== Appearance =====

function initAppearanceControls() {
    const toggle = document.getElementById('appearance-toggle');
    const panel = document.getElementById('appearance-panel');
    const root = document.documentElement;

    applyTheme(root.dataset.theme || getStoredValue(THEME_STORAGE_KEY, DEFAULT_THEME));
    applyPalette(root.dataset.palette || getStoredValue(PALETTE_STORAGE_KEY, DEFAULT_PALETTE));
    syncAppearanceControls();

    toggle?.addEventListener('click', () => {
        const isOpen = !panel?.classList.contains('hidden');
        panel?.classList.toggle('hidden', isOpen);
        toggle.setAttribute('aria-expanded', String(!isOpen));
    });

    document.querySelectorAll('[data-theme-option]').forEach((button) => {
        button.addEventListener('click', () => {
            applyTheme(button.getAttribute('data-theme-option') || DEFAULT_THEME);
            syncAppearanceControls();
        });
    });

    document.querySelectorAll('[data-palette-option]').forEach((button) => {
        button.addEventListener('click', () => {
            applyPalette(button.getAttribute('data-palette-option') || DEFAULT_PALETTE);
            syncAppearanceControls();
        });
    });

    document.addEventListener('click', (event) => {
        const target = event.target;
        if (!(target instanceof Element) || !panel || !toggle) return;
        if (panel.classList.contains('hidden')) return;
        if (panel.contains(target) || toggle.contains(target)) return;
        panel.classList.add('hidden');
        toggle.setAttribute('aria-expanded', 'false');
    });

    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !panel || !toggle) return;
        panel.classList.add('hidden');
        toggle.setAttribute('aria-expanded', 'false');
    });
}

function applyTheme(theme) {
    const root = document.documentElement;
    root.dataset.theme = theme;
    setStoredValue(THEME_STORAGE_KEY, theme);
}

function applyPalette(palette) {
    const root = document.documentElement;
    root.dataset.palette = palette;
    setStoredValue(PALETTE_STORAGE_KEY, palette);
}

function syncAppearanceControls() {
    const root = document.documentElement;
    const activeTheme = root.dataset.theme || DEFAULT_THEME;
    const activePalette = root.dataset.palette || DEFAULT_PALETTE;

    document.querySelectorAll('[data-theme-option]').forEach((button) => {
        button.classList.toggle('active', button.getAttribute('data-theme-option') === activeTheme);
    });

    document.querySelectorAll('[data-palette-option]').forEach((button) => {
        button.classList.toggle('active', button.getAttribute('data-palette-option') === activePalette);
    });
}

function getStoredValue(key, fallback) {
    try {
        return localStorage.getItem(key) || fallback;
    } catch (error) {
        return fallback;
    }
}

function setStoredValue(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch (error) {
        console.warn('Local storage unavailable:', error);
    }
}
