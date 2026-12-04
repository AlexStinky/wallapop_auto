"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.browserService = void 0;
const playwright_1 = require("playwright");
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const uploads_1 = require("../uploads");
const COOKIES_PATH = path.join(process.cwd(), '.session-cookies.json');
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const DROPDOWN_TRIGGER = '.walla-dropdown__inner-input, [aria-haspopup="listbox"], [role="button"], [role="combobox"]';
const ENABLED_OPTION = ':is(walla-dropdown-item, [role="option"]):not([aria-disabled="true"], [disabled]):visible';
const TITLE_INPUT = 'input#title, input[name="title"], input[placeholder*="Título" i], input[placeholder*="Title" i]';
const PUBLICATION_SUCCESS = /tu anuncio (?:se ha publicado|ha sido publicado|est[aá] publicado)|^anuncio publicado[.!]?$|ya est[aá] en venta|tu producto ya est[aá] publicado|¡yuhu!\s*producto subido|^producto subido[.!]?$/i;
function publishedListing(url, base) {
    let listing;
    try {
        listing = new URL(url, base);
    }
    catch {
        return;
    }
    if (listing.protocol !== 'https:' || !/(^|\.)wallapop\.com$/i.test(listing.hostname))
        return;
    const slug = listing.pathname.match(/^\/(?:app\/)?(?:item|anuncio|i)\/([^/]+)\/?$/i)?.[1];
    if (!slug || /^(?:new|edit|upload)$/i.test(slug))
        return;
    return { success: true, wallapopId: slug.match(/(?:^|-)(\d+)$/)?.[1], url: listing.href };
}
class BrowserService {
    constructor() {
        this.browser = null;
        this.context = null;
        this.page = null;
        this.isHeadless = true;
    }
    // ─── Lifecycle ──────────────────────────────────────────────────────────────
    async initialize(headless) {
        if (this.browser) {
            await this.close();
        }
        this.isHeadless = headless;
        const launchArgs = [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-blink-features=AutomationControlled',
            '--disable-infobars',
            ...(headless ? [] : ['--start-maximized']),
        ];
        try {
            // Prefer real Google Chrome on system if available to avoid bot detection
            this.browser = await playwright_1.chromium.launch({
                headless,
                channel: 'chrome',
                args: launchArgs,
                ignoreDefaultArgs: ['--enable-automation'],
            });
        }
        catch (_) {
            this.browser = await playwright_1.chromium.launch({
                headless,
                args: launchArgs,
                ignoreDefaultArgs: ['--enable-automation'],
            });
        }
        this.context = await this.browser.newContext({
            userAgent: DESKTOP_UA,
            viewport: headless ? { width: 1280, height: 800 } : null,
            locale: 'es-ES',
            timezoneId: 'Europe/Madrid',
            // Load saved cookies if they exist
            storageState: fs.existsSync(COOKIES_PATH) ? COOKIES_PATH : undefined,
        });
        // Mask webdriver and automation flags
        await this.context.addInitScript(() => {
            Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
            Object.defineProperty(navigator, 'platform', { get: () => 'Win32' });
            window.chrome = window.chrome || {
                app: { isInstalled: false },
                runtime: {},
            };
        });
        this.page = await this.context.newPage();
        if (!headless && this.page) {
            await this.page.bringToFront().catch(() => null);
        }
        console.log('[Browser] Initialized (headless=%s, desktop)', headless);
    }
    // ─── Cookie Management & Manual Login ────────────────────────────────────────
    async importCookies(raw) {
        try {
            let cookies = [];
            let origins = [];
            const trimmed = raw.trim();
            if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
                const parsed = JSON.parse(trimmed);
                if (Array.isArray(parsed)) {
                    // Format from Cookie-Editor / EditThisCookie extension
                    cookies = parsed.map((c) => ({
                        name: c.name,
                        value: c.value,
                        domain: c.domain?.startsWith('.') ? c.domain : `.${c.domain || 'wallapop.com'}`,
                        path: c.path || '/',
                        expires: c.expirationDate ?? c.expires ?? -1,
                        httpOnly: Boolean(c.httpOnly),
                        secure: Boolean(c.secure),
                        sameSite: c.sameSite === 'no_restriction'
                            ? 'None'
                            : c.sameSite === 'strict'
                                ? 'Strict'
                                : 'Lax',
                    }));
                }
                else if (parsed.cookies && Array.isArray(parsed.cookies)) {
                    // Playwright storageState format
                    cookies = parsed.cookies;
                    origins = parsed.origins || [];
                }
            }
            else {
                // Raw cookie header string: "cookie1=val1; cookie2=val2"
                const parts = trimmed.split(';');
                for (const part of parts) {
                    const idx = part.indexOf('=');
                    if (idx > 0) {
                        const name = part.slice(0, idx).trim();
                        const value = part.slice(idx + 1).trim();
                        if (name) {
                            cookies.push({
                                name,
                                value,
                                domain: '.wallapop.com',
                                path: '/',
                                expires: -1,
                                httpOnly: false,
                                secure: true,
                                sameSite: 'Lax',
                            });
                        }
                    }
                }
            }
            if (cookies.length === 0) {
                return { success: false, count: 0, error: 'Не знайдено жодного кукі у введеному тексті' };
            }
            const storageState = {
                cookies,
                origins,
            };
            fs.writeFileSync(COOKIES_PATH, JSON.stringify(storageState, null, 2), 'utf-8');
            console.log('[Browser] Imported %d cookies into %s', cookies.length, COOKIES_PATH);
            return { success: true, count: cookies.length };
        }
        catch (err) {
            console.error('[Browser] importCookies error:', err);
            return { success: false, count: 0, error: err.message || 'Помилка розбору кукі' };
        }
    }
    async openBrowserForManualLogin(maxWaitMs = 180000) {
        try {
            if (this.browser) {
                await this.close();
            }
            console.log('[Browser] Opening browser for manual login...');
            this.isHeadless = false;
            const launchArgs = [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-blink-features=AutomationControlled',
                '--start-maximized',
            ];
            try {
                this.browser = await playwright_1.chromium.launch({
                    headless: false,
                    channel: 'chrome',
                    args: launchArgs,
                    ignoreDefaultArgs: ['--enable-automation'],
                });
            }
            catch (_) {
                this.browser = await playwright_1.chromium.launch({
                    headless: false,
                    args: launchArgs,
                    ignoreDefaultArgs: ['--enable-automation'],
                });
            }
            this.context = await this.browser.newContext({
                userAgent: DESKTOP_UA,
                locale: 'es-ES',
                timezoneId: 'Europe/Madrid',
                viewport: null,
                storageState: fs.existsSync(COOKIES_PATH) ? COOKIES_PATH : undefined,
            });
            await this.context.addInitScript(() => {
                Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
                Object.defineProperty(navigator, 'platform', { get: () => 'Win32' });
            });
            this.page = await this.context.newPage();
            await this.page.goto('https://es.wallapop.com/auth/onboarding', { waitUntil: 'domcontentloaded' });
            await this.acceptCookies(this.page);
            console.log('[Browser] Waiting for user to complete manual login (max %ds)...', maxWaitMs / 1000);
            const startTime = Date.now();
            let loggedIn = false;
            while (Date.now() - startTime < maxWaitMs) {
                await this.page.waitForTimeout(3000);
                if (!this.browser || !this.page || this.page.isClosed()) {
                    console.log('[Browser] Browser window closed');
                    break;
                }
                const currentUrl = this.page.url();
                if (currentUrl.includes('es.wallapop.com') &&
                    !currentUrl.includes('/auth/') &&
                    !currentUrl.includes('onboarding') &&
                    !currentUrl.includes('login') &&
                    !currentUrl.includes('accounts.wallapop.com')) {
                    loggedIn = true;
                    console.log('[Browser] Detected successful login! URL: %s', currentUrl);
                    await this.randomDelay(2000, 3000);
                    break;
                }
            }
            if (this.context) {
                await this.context.storageState({ path: COOKIES_PATH });
                console.log('[Browser] Saved session cookies to %s', COOKIES_PATH);
            }
            await this.close();
            return {
                success: loggedIn,
                message: loggedIn
                    ? 'Авторизація успішна! Сесія збережена.'
                    : 'Браузер закрито. Якщо ви встигли авторизуватися, сесію збережено.',
            };
        }
        catch (err) {
            await this.close().catch(() => null);
            return { success: false, message: err.message || 'Помилка відкриття браузера' };
        }
    }
    async close({ keepPageOpen = false } = {}) {
        try {
            if (this.context) {
                await this.context.storageState({ path: COOKIES_PATH });
            }
        }
        catch (_) {
            // Saving state is best-effort
        }
        if (keepPageOpen && !this.isHeadless && this.page && !this.page.isClosed()) {
            console.log('[Browser] Leaving the category form open for inspection');
            return;
        }
        await this.page?.close().catch(() => null);
        await this.context?.close().catch(() => null);
        await this.browser?.close().catch(() => null);
        this.page = null;
        this.context = null;
        this.browser = null;
        console.log('[Browser] Closed');
    }
    clearCookies() {
        let deleted = false;
        const pathsToCheck = [
            COOKIES_PATH,
            path.resolve(__dirname, '../../.session-cookies.json'),
            path.resolve(process.cwd(), '.session-cookies.json'),
            path.resolve(process.cwd(), '../.session-cookies.json'),
        ];
        for (const p of pathsToCheck) {
            try {
                if (fs.existsSync(p)) {
                    fs.unlinkSync(p);
                    deleted = true;
                    console.log('[Browser] Cleared Wallapop cookies file %s', p);
                }
            }
            catch (err) {
                console.warn('[Browser] Error deleting %s:', p, err);
            }
        }
        return deleted;
    }
    // ─── Helpers ────────────────────────────────────────────────────────────────
    async ensurePage() {
        if (!this.browser || !this.context) {
            await this.initialize(this.isHeadless);
        }
        if (!this.page || this.page.isClosed()) {
            this.page = await this.context.newPage();
            await this.page.bringToFront().catch(() => null);
        }
        return this.page;
    }
    getPage() {
        if (!this.page || this.page.isClosed())
            throw new Error('Browser not initialized. Call initialize() first.');
        return this.page;
    }
    async randomDelay(minMs = 800, maxMs = 2500) {
        const ms = minMs + Math.random() * (maxMs - minMs);
        await this.getPage().waitForTimeout(ms);
    }
    async screenshot(label) {
        try {
            const dir = path.join(process.cwd(), 'debug-screenshots');
            fs.mkdirSync(dir, { recursive: true });
            const file = path.join(dir, `${Date.now()}-${label}.png`);
            await this.getPage().screenshot({ path: file, fullPage: true });
            console.log('[Browser] Screenshot saved: %s', file);
        }
        catch (_) {
            // Non-critical
        }
    }
    // ─── Popups & Cookies ────────────────────────────────────────────────────────
    async acceptCookies(page) {
        try {
            const cookieSelectors = [
                '#cmpbntyestxt',
                '.cmpboxbtnyes',
                'a.cmpboxbtnyes',
                '#cmpwelcomebox a.cmpboxbtn',
                'a.cmpboxbtn',
                '#didomi-notice-agree-button',
                'button#didomi-notice-agree-button',
                '#onetrust-accept-btn-handler',
                'button:has-text("Aceptar todo")',
                'a:has-text("Aceptar todo")',
                'button:has-text("Aceptar todas")',
                'button:has-text("Aceptar")',
                'a:has-text("Aceptar")',
                'button:has-text("Rechazar todo")',
                'a:has-text("Rechazar todo")',
                '[id*="accept-cookie"]',
                '[data-testid*="cookie-accept"]',
            ];
            for (const sel of cookieSelectors) {
                const btn = page.locator(sel).first();
                if (await btn.isVisible({ timeout: 1000 }).catch(() => false)) {
                    console.log('[Browser] Accepting cookies via: %s', sel);
                    await btn.click({ force: true }).catch(() => null);
                    await this.randomDelay(800, 1500);
                    return true;
                }
            }
            // Check all frames (in case ConsentManager is rendered inside an iframe)
            for (const frame of page.frames()) {
                for (const sel of cookieSelectors) {
                    const btn = frame.locator(sel).first();
                    if (await btn.isVisible({ timeout: 500 }).catch(() => false)) {
                        console.log('[Browser] Accepting cookies inside frame via: %s', sel);
                        await btn.click({ force: true }).catch(() => null);
                        await this.randomDelay(800, 1500);
                        return true;
                    }
                }
            }
            // Fallback via getByText
            const textBtn = page.getByText('Aceptar todo', { exact: false }).first();
            if (await textBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
                console.log('[Browser] Accepting cookies via getByText');
                await textBtn.click({ force: true }).catch(() => null);
                await this.randomDelay(800, 1500);
                return true;
            }
        }
        catch (_) {
            // Ignore
        }
        return false;
    }
    async dismissPopups(page) {
        try {
            const dismissSelectors = [
                'button:has-text("Ahora no")',
                'button:has-text("No, gracias")',
                'button:has-text("Rechazar")',
                'button[aria-label="Cerrar"]',
                'button[aria-label="Close"]',
                '[data-testid="close-button"]',
                '.modal-close',
                'button:has-text("Continuar en la web")',
                'button:has-text("Seguir en la web")',
            ];
            for (const sel of dismissSelectors) {
                const btn = page.locator(sel).first();
                if (await btn.isVisible({ timeout: 1000 }).catch(() => false)) {
                    // Do not dismiss error toasts or alerts!
                    const isErrorAlert = await btn
                        .evaluate((el) => {
                        const alertBox = el.closest('[role="alert"], [role="alertdialog"], [class*="error" i], [class*="danger" i], [class*="toast" i], [class*="snackbar" i], walla-toast, walla-snackbar, walla-banner, ts-snackbar, ts-toast');
                        return Boolean(alertBox);
                    })
                        .catch(() => false);
                    if (isErrorAlert) {
                        console.log('[Browser] Skipping dismiss for error/alert popup button: %s', sel);
                        continue;
                    }
                    console.log('[Browser] Dismissing popup: %s', sel);
                    await btn.click({ force: true }).catch(() => null);
                    await this.randomDelay(300, 600);
                }
            }
        }
        catch (_) {
            // Ignore
        }
    }
    async selectEstandarShipping(page) {
        try {
            console.log('[Browser] Checking for "Tamaño del producto" (Estándar vs Voluminoso) shipping section...');
            // 1. Check if the block is present on the page via selector
            const standardSelector = page
                .locator('input#delivery, walla-radio[arialabel="delivery"], #standardDescription1, #standardShippingIcon')
                .first();
            const isVisible = await standardSelector.isVisible({ timeout: 2500 }).catch(() => false);
            const isPresentInDom = isVisible || await page.evaluate(() => {
                return Boolean(document.querySelector('input#delivery, walla-radio[arialabel="delivery"], #standardDescription1, #itemSizeTitle'));
            }).catch(() => false);
            if (!isPresentInDom) {
                console.log('[Browser] Estándar shipping block not detected on page.');
                return false;
            }
            console.log('[Browser] Found Estándar shipping block. Ensuring "Estándar" (#delivery) is selected...');
            await standardSelector.scrollIntoViewIfNeeded().catch(() => null);
            // 2. Select via deep DOM evaluation
            const selected = await page.evaluate(() => {
                function queryAllDeep(selector, root = document) {
                    let results = Array.from(root.querySelectorAll(selector));
                    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
                    while (walker.nextNode()) {
                        const node = walker.currentNode;
                        if (node.shadowRoot) {
                            results = results.concat(queryAllDeep(selector, node.shadowRoot));
                        }
                    }
                    return results;
                }
                const deliveryRadio = (document.querySelector('input#delivery') ||
                    queryAllDeep('input#delivery')[0] ||
                    queryAllDeep('walla-radio[arialabel="delivery"] input[type="radio"]')[0]);
                const deliveryWrapper = (document.querySelector('walla-radio[arialabel="delivery"]') ||
                    queryAllDeep('walla-radio[arialabel="delivery"]')[0]);
                const standardText = document.querySelector('#standardDescription1');
                const standardIcon = document.querySelector('#standardShippingIcon');
                if (deliveryRadio && deliveryRadio.checked) {
                    return true; // Already selected
                }
                // Trigger clicks on text, icon, and web component host
                if (standardText)
                    standardText.click();
                if (standardIcon)
                    standardIcon.click();
                if (deliveryWrapper)
                    deliveryWrapper.click();
                if (deliveryRadio) {
                    deliveryRadio.checked = true;
                    deliveryRadio.click();
                    deliveryRadio.dispatchEvent(new Event('input', { bubbles: true }));
                    deliveryRadio.dispatchEvent(new Event('change', { bubbles: true }));
                }
                return true;
            }).catch(() => false);
            // 3. Playwright click fallback directly on the radio wrapper or input
            try {
                const radio = page.locator('walla-radio[arialabel="delivery"], input#delivery, #standardDescription1').first();
                if (await radio.isVisible().catch(() => false)) {
                    await radio.click({ force: true }).catch(() => null);
                }
            }
            catch (_) { }
            console.log('[Browser] "Estándar" selected. Waiting for weight/size options to appear...');
            await this.randomDelay(1500, 2500);
            return selected;
        }
        catch (e) {
            console.warn('[Browser] Error selecting Estándar:', e);
            return false;
        }
    }
    async selectCondition(page, rawCondition) {
        try {
            console.log('[Browser] [Estado] Attempting to select condition: %s...', rawCondition);
            const conditionMap = {
                new: ['Nuevo', 'Sin abrir', 'Precintado', 'New'],
                nuevo: ['Nuevo', 'Sin abrir', 'Precintado', 'New'],
                like_new: ['Como nuevo', 'En perfecto estado', 'Like new'],
                used_like_new: ['Como nuevo', 'En perfecto estado', 'Like new'],
                'como nuevo': ['Como nuevo', 'En perfecto estado', 'Like new'],
                good: ['En buen estado', 'Buen estado', 'Good condition', 'Good'],
                used_good: ['En buen estado', 'Buen estado', 'Good condition', 'Good'],
                'en buen estado': ['En buen estado', 'Buen estado', 'Good condition', 'Good'],
                fair: ['En condiciones aceptables', 'Aceptable', 'Con marcas de uso', 'Fair'],
                used_fair: ['En condiciones aceptables', 'Aceptable', 'Con marcas de uso', 'Fair'],
                aceptable: ['En condiciones aceptables', 'Aceptable', 'Con marcas de uso', 'Fair'],
                'en condiciones aceptables': ['En condiciones aceptables', 'Aceptable', 'Con marcas de uso', 'Fair'],
                poor: ['Lo ha dado todo', 'Para piezas', 'No funciona', 'For parts'],
                'para piezas': ['Lo ha dado todo', 'Para piezas', 'No funciona', 'For parts'],
                'lo ha dado todo': ['Lo ha dado todo', 'Para piezas', 'No funciona', 'For parts'],
            };
            const conditionIndexMap = {
                new: 0,
                nuevo: 0,
                like_new: 1,
                used_like_new: 1,
                como_nuevo: 1,
                'como nuevo': 1,
                good: 2,
                used_good: 2,
                en_buen_estado: 2,
                'en buen estado': 2,
                fair: 3,
                used_fair: 3,
                aceptable: 3,
                poor: 4,
                para_piezas: 4,
                'para piezas': 4,
                lo_ha_dado_todo: 4,
                'lo ha dado todo': 4,
            };
            const normKey = (rawCondition || '').toLowerCase().trim();
            const conditionLabels = conditionMap[normKey] ?? ['Como nuevo', 'En buen estado', 'Nuevo'];
            const targetIndex = conditionIndexMap[normKey] ?? 1;
            // Blur active element to commit any text input and let UI settle
            await page.evaluate(() => {
                if (document.activeElement && document.activeElement instanceof HTMLElement) {
                    document.activeElement.blur();
                }
            }).catch(() => null);
            await this.randomDelay(300, 600);
            // Helper function to check if Estado has an actual value selected
            const isEstadoSelected = async () => {
                return await page.evaluate(({ labels }) => {
                    function queryAllDeep(selector, root = document) {
                        let results = Array.from(root.querySelectorAll(selector));
                        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
                        while (walker.nextNode()) {
                            const node = walker.currentNode;
                            if (node.shadowRoot) {
                                results = results.concat(queryAllDeep(selector, node.shadowRoot));
                            }
                        }
                        return results;
                    }
                    const allKnown = ['nuevo', 'como nuevo', 'en buen estado', 'buen estado', 'en condiciones aceptables', 'aceptable', 'lo ha dado todo', 'para piezas'];
                    const dropdowns = queryAllDeep('walla-dropdown, tsl-dropdown, walla-select, div[class*="dropdown" i]');
                    for (const d of dropdowns) {
                        const txt = (d.textContent || '').trim();
                        const ariaLbl = (d.getAttribute('aria-label') || '').toLowerCase();
                        const lbl = (d.getAttribute('label') || '').toLowerCase();
                        const testId = (d.getAttribute('data-testid') || '').toLowerCase();
                        const id = (d.getAttribute('id') || '').toLowerCase();
                        const name = (d.getAttribute('name') || '').toLowerCase();
                        const hasConditionInput = Boolean(d.querySelector('input#condition, input[name="condition"]'));
                        if (hasConditionInput ||
                            testId === 'condition' ||
                            ariaLbl.includes('estado') ||
                            lbl.includes('estado') ||
                            id.includes('estado') ||
                            id.includes('condition') ||
                            name.includes('estado') ||
                            name.includes('condition') ||
                            (/\bestado\b/i.test(txt) && !txt.includes('marca') && !txt.includes('color') && !txt.includes('categoría'))) {
                            // 1. Check hidden input or visible text input value (Stencil walla-dropdown stores value in <input>)
                            const hiddenInp = d.querySelector('input.walla-dropdown__inner-input__hidden-input, input#condition, input[name="condition"]');
                            if (hiddenInp)
                                return Boolean(hiddenInp.value.trim());
                            const displayInp = d.querySelector('walla-text-input input, input:not([type="hidden"])');
                            if (displayInp && displayInp.value && displayInp.value.trim() !== '') {
                                return true;
                            }
                            // 2. Check selected dropdown item
                            if (d.querySelector('walla-dropdown-item[aria-selected="true"], [role="option"][aria-selected="true"]')) {
                                return true;
                            }
                            // 3. Fallback: check inner text
                            const valEl = d.querySelector('.walla-dropdown__inner-input, [class*="value" i], [class*="selected" i], [role="button"]');
                            const valText = (valEl?.textContent || '').trim().toLowerCase();
                            if (labels.some(l => valText.includes(l.toLowerCase())) || allKnown.some(k => valText.includes(k))) {
                                return true;
                            }
                        }
                    }
                    return false;
                }, { labels: conditionLabels }).catch(() => false);
            };
            for (let attempt = 1; attempt <= 3; attempt++) {
                console.log('[Browser] [Estado] Selection attempt %d of 3...', attempt);
                if (await isEstadoSelected()) {
                    console.log('[Browser] [Estado] Estado is already verified as selected!');
                    return true;
                }
                // Scroll specifically to Estado area
                const estadoHeadingOrLabel = page
                    .locator('text=/^\\s*Estado\\s*\\*?\\s*$/i')
                    .or(page.locator('label:has-text("Estado")'))
                    .or(page.locator('walla-dropdown[label*="estado" i], tsl-dropdown[label*="estado" i]'))
                    .first();
                if (await estadoHeadingOrLabel.isVisible({ timeout: 2000 }).catch(() => false)) {
                    await estadoHeadingOrLabel.scrollIntoViewIfNeeded().catch(() => null);
                    await this.randomDelay(300, 600);
                }
                else {
                    await page.evaluate(() => {
                        const desc = document.querySelector('textarea#description, textarea[name="description"]');
                        if (desc) {
                            desc.scrollIntoView({ block: 'center' });
                            window.scrollBy(0, 200);
                        }
                    }).catch(() => null);
                    await this.randomDelay(300, 500);
                }
                // ── Phase 1: Check if options or native select are already directly available on page
                const directSelected = await page.evaluate(({ labels, targetIdx }) => {
                    function queryAllDeep(selector, root = document) {
                        let results = Array.from(root.querySelectorAll(selector));
                        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
                        while (walker.nextNode()) {
                            const node = walker.currentNode;
                            if (node.shadowRoot) {
                                results = results.concat(queryAllDeep(selector, node.shadowRoot));
                            }
                        }
                        return results;
                    }
                    // Native <select> check
                    const selects = queryAllDeep('select');
                    for (const sel of selects) {
                        const lbl = (sel.closest('label, div, fieldset')?.textContent || '') + ' ' + (sel.name || '') + ' ' + (sel.id || '');
                        if (/\bestado\b/i.test(lbl) || /\bcondition\b/i.test(lbl)) {
                            for (let i = 0; i < sel.options.length; i++) {
                                const optText = (sel.options[i].text || '').toLowerCase();
                                if (labels.some(l => optText.includes(l.toLowerCase()))) {
                                    sel.selectedIndex = i;
                                    sel.dispatchEvent(new Event('input', { bubbles: true }));
                                    sel.dispatchEvent(new Event('change', { bubbles: true }));
                                    return true;
                                }
                            }
                            if (sel.options.length > targetIdx + 1) {
                                sel.selectedIndex = targetIdx + 1; // +1 if 0 is placeholder
                                sel.dispatchEvent(new Event('input', { bubbles: true }));
                                sel.dispatchEvent(new Event('change', { bubbles: true }));
                                return true;
                            }
                        }
                    }
                    // Direct visible radio / chips / cards check
                    const containers = queryAllDeep('section, div, fieldset, [class*="section" i], [class*="field" i], [class*="group" i]');
                    const estadoContainer = containers.find(c => {
                        const text = (c.textContent || '').trim();
                        if (text.length > 800)
                            return false;
                        return /\bestado\b/i.test(text) && !/estados unidos/i.test(text);
                    });
                    if (estadoContainer) {
                        const candidates = Array.from(estadoContainer.querySelectorAll('walla-radio, input[type="radio"], button, [role="radio"], [role="button"], label, div[class*="chip" i], div[class*="pill" i], div[class*="card" i], div[class*="item" i]'));
                        for (const label of labels) {
                            const match = candidates.find(el => {
                                const t = (el.textContent || '').trim().toLowerCase();
                                return t === label.toLowerCase() || t.includes(label.toLowerCase());
                            });
                            if (match && (match.offsetParent !== null || match.offsetHeight > 0)) {
                                match.scrollIntoView({ block: 'center' });
                                match.click();
                                const innerInp = match.querySelector('input') || (match.tagName.toLowerCase() === 'input' ? match : null);
                                if (innerInp)
                                    innerInp.click();
                                return true;
                            }
                        }
                    }
                    return false;
                }, { labels: conditionLabels, targetIdx: targetIndex }).catch(() => false);
                if (directSelected) {
                    console.log('[Browser] [Estado] Selected condition via direct visible option/select');
                    await this.randomDelay(400, 800);
                    return true;
                }
                // ── Phase 2: Find & Open Dropdown
                const conditionDropdownRoot = page
                    .locator('walla-dropdown[data-testid="condition"], walla-dropdown[aria-label*="Estado" i], walla-dropdown:has(input#condition), walla-dropdown:has(input[name="condition"]), walla-dropdown[label*="estado" i], tsl-dropdown[label*="estado" i]')
                    .or(page
                    .locator('walla-dropdown, tsl-dropdown, walla-select, div[class*="dropdown" i]')
                    .filter({ hasText: /\bEstado\b/i }))
                    .first();
                const dropdownLocator = conditionDropdownRoot
                    .locator('div[role="button"], .walla-dropdown__inner-input, button, [class*="inner" i]')
                    .or(page.locator('[id*="condition" i], [name*="condition" i], [formcontrolname*="condition" i], [id*="estado" i]').locator('div[role="button"], .walla-dropdown__inner-input, button, [class*="inner" i]'))
                    .or(page
                    .locator('text=/^\\s*Estado\\s*\\*?\\s*$/i')
                    .locator('xpath=ancestor::*[contains(@class, "dropdown") or contains(@class, "field") or contains(@class, "cell") or contains(@class, "col") or self::walla-dropdown or self::tsl-dropdown][1]//div[@role="button" or contains(@class, "inner")] | ..//div[@role="button"]'))
                    .first();
                if (await dropdownLocator.isVisible({ timeout: 2500 }).catch(() => false)) {
                    console.log('[Browser] [Estado] Clicking dropdown via locator...');
                    await dropdownLocator.scrollIntoViewIfNeeded().catch(() => null);
                    await dropdownLocator.click().catch(() => dropdownLocator.click({ force: true })).catch(() => null);
                    await this.randomDelay(500, 900);
                }
                // Check if options appeared inside the condition dropdown or open floating area
                const openOptionsLocator = conditionDropdownRoot
                    .locator('walla-floating-area:not([class*="hidden"]) walla-dropdown-item, walla-dropdown-item:visible, [role="option"]:visible')
                    .or(page.locator('walla-floating-area:not([class*="hidden"]) walla-dropdown-item, walla-dropdown-item:visible, tsl-dropdown-item:visible, [role="option"]:visible'))
                    .first();
                const optionsVisible = await openOptionsLocator.isVisible({ timeout: 1200 }).catch(() => false);
                if (!optionsVisible) {
                    console.log('[Browser] [Estado] Dropdown options not visible yet, triggering deep DOM click...');
                    await page.evaluate(() => {
                        function queryAllDeep(selector, root = document) {
                            let results = Array.from(root.querySelectorAll(selector));
                            const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
                            while (walker.nextNode()) {
                                const node = walker.currentNode;
                                if (node.shadowRoot) {
                                    results = results.concat(queryAllDeep(selector, node.shadowRoot));
                                }
                            }
                            return results;
                        }
                        const dropdowns = queryAllDeep('walla-dropdown, tsl-dropdown, walla-select, [class*="dropdown" i]');
                        for (const d of dropdowns) {
                            const ariaLbl = (d.getAttribute('aria-label') || '').toLowerCase();
                            const testId = (d.getAttribute('data-testid') || '').toLowerCase();
                            const lbl = (d.getAttribute('label') || '').toLowerCase();
                            const txt = (d.textContent || '').trim().toLowerCase();
                            const id = (d.getAttribute('id') || '').toLowerCase();
                            const name = (d.getAttribute('name') || '').toLowerCase();
                            const hasCondInput = Boolean(d.querySelector('input#condition, input[name="condition"]'));
                            if (hasCondInput ||
                                testId === 'condition' ||
                                ariaLbl.includes('estado') ||
                                lbl.includes('estado') ||
                                id.includes('estado') ||
                                id.includes('condition') ||
                                name.includes('estado') ||
                                name.includes('condition') ||
                                (/\bestado\b/i.test(txt) && !txt.includes('marca') && !txt.includes('color') && !txt.includes('categoría'))) {
                                const btn = d.querySelector('div[role="button"], .walla-dropdown__inner-input, button, [class*="inner" i]') || d;
                                btn.scrollIntoView({ block: 'center' });
                                btn.click();
                                btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
                                btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
                                btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                                return true;
                            }
                        }
                        const allElements = queryAllDeep('*');
                        const labelEl = allElements.find((el) => {
                            if (el.children.length > 3)
                                return false;
                            const t = (el.textContent || '').trim();
                            return /\bestado\b/i.test(t) && !/estados unidos/i.test(t) && t.length < 50;
                        });
                        if (labelEl) {
                            let p = labelEl.parentElement;
                            for (let i = 0; i < 5 && p; i++) {
                                const btn = p.querySelector('div[role="button"], button, .walla-dropdown__inner-input, [class*="inner" i], [class*="select" i]');
                                if (btn) {
                                    btn.scrollIntoView({ block: 'center' });
                                    btn.click();
                                    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                                    return true;
                                }
                                if (p.tagName.toLowerCase().includes('dropdown') || p.getAttribute('role') === 'button') {
                                    p.scrollIntoView({ block: 'center' });
                                    p.click();
                                    return true;
                                }
                                p = p.parentElement;
                            }
                        }
                        return false;
                    }).catch(() => false);
                    await this.randomDelay(600, 1000);
                }
                // ── Phase 3: Select Condition Option (scoped to Condition dropdown or open floating area)
                let conditionSelected = false;
                // Try Playwright locators scoped to condition dropdown items (matching aria-label or text)
                for (const label of conditionLabels) {
                    const escaped = label.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
                    const byAttr = conditionDropdownRoot
                        .locator(`walla-dropdown-item[aria-label*="${label}" i], [role="option"][aria-label*="${label}" i]`)
                        .first();
                    const byText = conditionDropdownRoot
                        .locator('walla-dropdown-item, tsl-dropdown-item, [role="option"], .walla-dropdown-item')
                        .filter({ hasText: new RegExp(escaped, 'i') })
                        .first();
                    const openByAttr = page
                        .locator(`walla-floating-area:not([class*="hidden"]) walla-dropdown-item[aria-label*="${label}" i], walla-floating-area:not([class*="hidden"]) [role="option"][aria-label*="${label}" i]`)
                        .first();
                    const candidate = (await byAttr.count().catch(() => 0)) > 0
                        ? byAttr
                        : (await openByAttr.count().catch(() => 0)) > 0
                            ? openByAttr
                            : byText;
                    if (await candidate.isVisible({ timeout: 1200 }).catch(() => false)) {
                        console.log('[Browser] [Estado] Selecting condition option by label: %s', label);
                        await candidate.scrollIntoViewIfNeeded().catch(() => null);
                        await candidate.click().catch(() => candidate.click({ force: true })).catch(() => null);
                        conditionSelected = true;
                        await this.randomDelay(500, 900);
                        break;
                    }
                }
                // If not selected via locator, use deep evaluate scoped to the Condition dropdown (matching aria-label or text)
                if (!conditionSelected) {
                    conditionSelected = await page.evaluate(({ labels, targetIdx }) => {
                        function queryAllDeep(selector, root = document) {
                            let results = Array.from(root.querySelectorAll(selector));
                            const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
                            while (walker.nextNode()) {
                                const node = walker.currentNode;
                                if (node.shadowRoot) {
                                    results = results.concat(queryAllDeep(selector, node.shadowRoot));
                                }
                            }
                            return results;
                        }
                        // Find the condition dropdown container first so we don't accidentally click Color/Material items
                        const dropdowns = queryAllDeep('walla-dropdown, tsl-dropdown, walla-select');
                        const condDropdown = dropdowns.find((d) => {
                            const ariaLbl = (d.getAttribute('aria-label') || '').toLowerCase();
                            const testId = (d.getAttribute('data-testid') || '').toLowerCase();
                            const lbl = (d.getAttribute('label') || '').toLowerCase();
                            const txt = (d.textContent || '').trim().toLowerCase();
                            return (Boolean(d.querySelector('input#condition, input[name="condition"]')) ||
                                testId === 'condition' ||
                                ariaLbl.includes('estado') ||
                                lbl.includes('estado') ||
                                (/\bestado\b/i.test(txt) && !txt.includes('color') && !txt.includes('material')));
                        });
                        const searchRoot = condDropdown || document;
                        const items = queryAllDeep('walla-dropdown-item, tsl-dropdown-item, [role="option"], .walla-dropdown-item', searchRoot);
                        const visibleItems = items.filter(it => it.offsetParent !== null || it.offsetHeight > 0);
                        const pool = visibleItems.length > 0 ? visibleItems : items;
                        // 1. Match by aria-label or textContent
                        for (const label of labels) {
                            const target = pool.find((it) => {
                                const aria = (it.getAttribute('aria-label') || '').trim().toLowerCase();
                                const t = (it.textContent || '').trim().toLowerCase();
                                return aria.includes(label.toLowerCase()) || t.includes(label.toLowerCase());
                            });
                            if (target) {
                                target.scrollIntoView({ block: 'center' });
                                target.click();
                                target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                                return true;
                            }
                        }
                        // 2. Index match fallback (only within condDropdown or visibleItems)
                        if ((condDropdown || visibleItems.length > 0) && pool.length > 0) {
                            const safeIdx = Math.min(Math.max(0, targetIdx), pool.length - 1);
                            const target = pool[safeIdx];
                            if (target) {
                                target.scrollIntoView({ block: 'center' });
                                target.click();
                                target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                                return true;
                            }
                        }
                        return false;
                    }, { labels: conditionLabels, targetIdx: targetIndex }).catch(() => false);
                    if (conditionSelected) {
                        console.log('[Browser] [Estado] Selected condition via deep evaluate fallback');
                        await this.randomDelay(500, 900);
                    }
                }
                // Close dropdown overlay if still open
                await page.keyboard.press('Escape').catch(() => null);
                await this.randomDelay(300, 600);
                // Verify that Estado was actually selected
                const verified = await isEstadoSelected();
                if (verified) {
                    console.log('[Browser] [Estado] Verified that Estado is selected on attempt %d!', attempt);
                    return true;
                }
                console.warn('[Browser] [Estado] Condition selection attempt %d did not verify as selected, retrying...', attempt);
                await this.randomDelay(800, 1500);
            }
            console.warn('[Browser] [Estado] Could not select condition after all attempts');
            return false;
        }
        catch (err) {
            console.warn('[Browser] [Estado] Error selecting condition:', err?.message || err);
            return false;
        }
    }
    async selectFirstCategory(page) {
        const fieldName = /^categor[ií]a(?:\s+y\s+subcategor[ií]a)?\s*\*?$/i;
        const sectionTitle = page.getByText(/^selecciona una categor[ií]a para tu anuncio$/i);
        const widgets = page.locator('walla-dropdown, tsl-dropdown, walla-select');
        const dropdown = page.locator('walla-dropdown:is([data-testid*="categor" i], [aria-label*="categor" i], [label*="categor" i]), ' +
            'walla-dropdown:has(.UploadCategoriesSelector__title, input[name="category"], input#category, [aria-haspopup="listbox"][aria-label*="categor" i])').or(widgets.filter({ has: page.getByText(fieldName) }));
        const visible = page.locator(':visible');
        const namedTrigger = dropdown.locator(DROPDOWN_TRIGGER + ', button')
            .or(page.getByRole('button', { name: fieldName }))
            .or(page.getByRole('combobox', { name: fieldName }))
            .and(visible).first();
        const categoryWidget = dropdown.and(visible).first();
        const otherTriggers = widgets.locator(DROPDOWN_TRIGGER + ', button').and(visible);
        const categoryContent = dropdown.locator('[role="listbox"], .walla-dropdown__floating-area, [slot="floating-area-content"]')
            .or(page.locator('[role="listbox"]:has(> .UploadCategoriesSelector__title)'));
        const details = page.locator(TITLE_INPUT)
            .or(page.locator('textarea#description, textarea[name="description"]')).and(visible).first();
        const continueButton = page.getByRole('button', { name: /^Continuar$/i }).and(visible).last();
        const openContent = page.locator(':visible:not(walla-floating-area:is(.walla-floating-area__wrapper--hidden, .walla-floating-area__wrapper--closed) *)');
        let menu = categoryContent.and(openContent);
        let trigger = namedTrigger;
        const categoryReady = namedTrigger.or(categoryWidget).or(menu.first()).first();
        await categoryReady.or(details).or(otherTriggers.first()).first().waitFor({ timeout: 12000 })
            .catch(() => { throw new Error('No apareció el selector de categoría de Wallapop'); });
        if (!(await categoryReady.isVisible())) {
            const hasCategorySection = await sectionTitle.and(visible).first().isVisible();
            await categoryReady.waitFor({ timeout: hasCategorySection ? 6000 : 2500 }).catch(() => undefined);
            if (!(await categoryReady.isVisible())) {
                if (!(await details.isVisible()) && await otherTriggers.count() === 1) {
                    trigger = otherTriggers.first();
                }
                else if (!hasCategorySection && await details.isVisible()) {
                    return;
                }
                else {
                    throw new Error('No apareció el campo «Categoría y subcategoría» de Wallapop');
                }
            }
        }
        if (!(await trigger.isVisible()) && await categoryWidget.isVisible())
            trigger = categoryWidget;
        const visibleOptions = page.locator(ENABLED_OPTION).and(openContent);
        let allowSeparateMenu = false;
        if (await trigger.isVisible()) {
            const controlledId = await trigger.getAttribute('aria-controls');
            if (controlledId) {
                const controlledMenu = page.locator('[id=' + JSON.stringify(controlledId) + ']');
                menu = categoryContent.or(controlledMenu).and(openContent);
            }
            const expanded = await trigger.getAttribute('aria-expanded');
            const visibleBefore = await visibleOptions.count();
            if (expanded === 'false' || (expanded !== 'true' && !(await menu.first().isVisible()))) {
                console.log('[Browser] Opening Wallapop category selector');
                await trigger.click({ timeout: 5000 });
                // Some versions render the options outside the dropdown as soon as it opens.
                allowSeparateMenu = visibleBefore === 0;
            }
            else if (expanded === 'true' && !(await menu.first().isVisible())) {
                allowSeparateMenu = true;
            }
        }
        else if (!(await menu.first().isVisible()) && await details.isVisible()) {
            return;
        }
        const headings = menu.locator('.UploadCategoriesSelector__title');
        const suggestions = headings
            .and(page.getByText('Categorías sugeridas', { exact: true }))
            .locator('xpath=following-sibling::walla-dropdown-item[@role="option"]' +
            '[preceding-sibling::*[contains(@class,"UploadCategoriesSelector__title")][1][normalize-space(.)="Categorías sugeridas"]]')
            .and(page.locator(ENABLED_OPTION));
        const scopedOptions = menu.locator(ENABLED_OPTION).and(openContent);
        const options = allowSeparateMenu ? scopedOptions.or(visibleOptions) : scopedOptions;
        const menuSignature = () => options.evaluateAll(items => items.map(item => (item.getAttribute('aria-label') || item.textContent || '').trim()).join('\n'));
        const closeMenu = async () => {
            if (!(await menu.first().isVisible()))
                return;
            await page.keyboard.press('Escape');
            if (await menu.first().isVisible() && await trigger.isVisible())
                await trigger.click({ timeout: 1500 });
            await menu.first().waitFor({ state: 'hidden', timeout: 1500 });
        };
        for (let level = 0; level < 5; level++) {
            try {
                await options.first().waitFor({ timeout: 12000 });
            }
            catch {
                const assigned = await trigger.locator('input').evaluateAll(inputs => inputs.some(input => Boolean(input.value.trim())));
                if (level === 0 && assigned && await details.isVisible()) {
                    await closeMenu();
                    return;
                }
                throw new Error('Wallapop no mostró opciones al abrir el selector de categoría');
            }
            // Wallapop may populate suggestions after rendering the full category list.
            if (level === 0 && await headings.first().isVisible()) {
                await suggestions.first().waitFor({ timeout: 2500 }).catch(() => undefined);
            }
            let first = options.first();
            if (await suggestions.first().isVisible())
                first = suggestions.first();
            else if (await scopedOptions.first().isVisible())
                first = scopedOptions.first();
            const previousMenu = await menuSignature();
            const label = await first.getAttribute('aria-label');
            const option = label ? options.and(page.locator('[aria-label=' + JSON.stringify(label) + ']')).first() : first;
            console.log('[Browser] Selecting first Wallapop category: %s', label || previousMenu.split('\n')[0]);
            const row = option.locator('walla-list-item:visible, [role="listitem"]:visible').first();
            let retryClick = true;
            try {
                await (await row.isVisible() ? row : option).click({ timeout: 2000 });
            }
            catch {
                await option.dispatchEvent('click', {}, { timeout: 1500 });
                retryClick = false;
            }
            const closeAfter = Date.now() + 1200;
            const deadline = Date.now() + 5000;
            let nextLevel = false;
            while (Date.now() < deadline) {
                const currentMenu = await menuSignature();
                if (currentMenu && currentMenu !== previousMenu && !(await option.isVisible())) {
                    nextLevel = true;
                    break;
                }
                if (currentMenu && Date.now() >= closeAfter && await option.isVisible()) {
                    if (await option.getAttribute('aria-selected') === 'true' && await details.isVisible()) {
                        await closeMenu();
                        return;
                    }
                    if (retryClick && currentMenu === previousMenu) {
                        await option.dispatchEvent('click', {}, { timeout: 1500 });
                        retryClick = false;
                    }
                }
                if (!currentMenu && !(await options.first().isVisible())) {
                    if (await details.isVisible())
                        return;
                    if (await continueButton.isEnabled({ timeout: 200 }).catch(() => false)) {
                        await continueButton.click({ timeout: 5000 });
                        await details.waitFor({ timeout: 10000 })
                            .catch(() => { throw new Error('No apareció el formulario tras elegir la categoría de Wallapop'); });
                        return;
                    }
                }
                await page.waitForTimeout(100);
            }
            if (!nextLevel)
                break;
        }
        throw new Error('Wallapop no confirmó la selección de categoría');
    }
    async findInvalidRequiredFields(page) {
        const dropdown = 'walla-dropdown, tsl-dropdown, walla-select';
        const fields = page.locator(':is(' + dropdown + ', input:not([type="hidden"]), textarea, select, [role="radiogroup"]):visible');
        const invalid = await fields.evaluateAll((elements, { dropdown, trigger }) => elements.flatMap((element, index) => {
            const isDropdown = element.matches(dropdown);
            if (element.closest('[role="listbox"], [inert], [aria-hidden="true"]') ||
                (!isDropdown && element.closest(dropdown)) ||
                element.matches(':disabled, [aria-disabled="true"]'))
                return [];
            const control = isDropdown ? element.querySelector(trigger) : element;
            if (control?.matches(':disabled, [aria-disabled="true"]'))
                return [];
            const stored = isDropdown
                ? control?.querySelector('input[type="hidden"]') ??
                    element.querySelector('input.walla-dropdown__inner-input__hidden-input')
                : null;
            const native = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ||
                element instanceof HTMLSelectElement ? element : null;
            const wrapper = element.closest('walla-text-input, tsl-upload-form-field-host, fieldset');
            const label = Array.from(native?.labels ?? []).map(item => item.textContent?.trim()).find(Boolean) ||
                element.getAttribute('aria-label') || control?.getAttribute('aria-label') ||
                element.getAttribute('label') || (isDropdown ? element.querySelector('label') : wrapper?.querySelector('legend'))?.textContent?.trim() ||
                native?.getAttribute('placeholder') || '';
            const key = (stored?.name || stored?.id || native?.name || element.id || element.getAttribute('data-testid') || label)
                .toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s*\*+\s*$/, '').trim();
            const markers = [element, control, stored, wrapper];
            const required = markers.some(item => item?.matches('[required], [aria-required="true"], [aria-invalid="true"]')) ||
                /\*/.test(label) || /^(title|description|price_amount|price|condition)$/.test(key);
            const invalid = markers.some(item => item?.getAttribute('aria-invalid') === 'true') ||
                (native?.willValidate && !native.validity.valid);
            if (!required && !invalid)
                return [];
            let empty;
            let kind = 'other';
            if (isDropdown) {
                const display = control?.querySelector('input:not([type="hidden"])');
                empty = stored ? !stored.value.trim() : !display?.value.trim() &&
                    !element.querySelector('[aria-selected="true"], [aria-checked="true"], input:checked');
                kind = 'dropdown';
            }
            else if (native instanceof HTMLInputElement && native.type === 'radio') {
                const root = native.getRootNode();
                empty = native.name ? !Array.from(root.querySelectorAll('input[type="radio"]:checked'))
                    .some(item => item.name === native.name && item.form === native.form) : !native.checked;
            }
            else if (native instanceof HTMLInputElement && native.type === 'checkbox') {
                empty = !native.checked;
            }
            else if (native instanceof HTMLInputElement && native.type === 'file') {
                empty = !native.files?.length;
            }
            else if (native) {
                empty = !native.value.trim();
                kind = native instanceof HTMLSelectElement ? 'select' : 'text';
            }
            else {
                empty = !element.querySelector('[aria-checked="true"], input:checked');
            }
            return (required && empty) || invalid
                ? [{ index, kind, key, label: label || key || 'Campo obligatorio', empty }]
                : [];
        }), { dropdown, trigger: DROPDOWN_TRIGGER });
        return invalid.map(({ index, ...field }) => ({ ...field, locator: fields.nth(index) }));
    }
    async ensureRequiredFieldsFilled(page, product) {
        const productValues = {
            title: product.title, titulo: product.title,
            description: product.description, descripcion: product.description,
            price_amount: product.price, price: product.price, precio: product.price,
            brand: product.brand, marca: product.brand,
            model: product.model, modelo: product.model,
            year: product.year, ano: product.year,
            style: product.style, estilo: product.style,
            material: product.material, color: product.color,
            location: product.location, ubicacion: product.location,
            weight: product.weight, peso: product.weight,
        };
        const normalize = (value) => value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s*\*+\s*$/, '').trim();
        const initial = await this.findInvalidRequiredFields(page);
        let remaining = initial;
        for (const original of initial) {
            const field = remaining.find(item => item.key === original.key && item.label === original.label && item.kind === original.kind);
            if (!field)
                continue;
            const { kind, label, key, locator, empty } = field;
            const value = String(productValues[key] ?? productValues[normalize(label)] ?? '').trim();
            try {
                if (kind === 'dropdown' && (key === 'condition' || normalize(label) === 'estado')) {
                    if (empty)
                        await this.selectCondition(page, product.condition);
                }
                else if (kind === 'dropdown' && empty && !/categor/i.test(key + label)) {
                    const trigger = locator.locator(DROPDOWN_TRIGGER).and(page.locator(':visible')).first();
                    const options = locator.locator(ENABLED_OPTION);
                    if (!(await options.first().isVisible()) && await trigger.getAttribute('aria-expanded', { timeout: 2500 }) !== 'true') {
                        await trigger.click({ timeout: 2500 });
                    }
                    const choices = [value, 'Otro', 'Otros', 'Sin marca', 'Estándar'].map(normalize).filter(Boolean);
                    await options.first().waitFor({ timeout: 2500 }).catch(() => undefined);
                    const labels = await options.evaluateAll(items => items.map(item => item.getAttribute('aria-label') || item.textContent || ''));
                    const match = choices.map(choice => labels.findIndex(option => normalize(option) === choice)).find(index => index >= 0);
                    if (match !== undefined) {
                        await options.nth(match).click({ timeout: 2500 });
                        const confirm = locator.locator('.walla-dropdown__sticky-button :is(walla-button, button):visible').first();
                        if (await confirm.isVisible())
                            await confirm.click({ timeout: 2500 });
                    }
                    if (await options.first().isVisible())
                        await page.keyboard.press('Escape');
                }
                else if (kind === 'text' && value && await locator.isEditable({ timeout: 2500 })) {
                    const limit = await locator.evaluate((input) => input.maxLength);
                    const text = limit >= 0 ? value.slice(0, limit) : value;
                    if (await locator.inputValue() !== text) {
                        await locator.fill(text, { timeout: 2500 });
                        await locator.press('Tab', { timeout: 2500 });
                    }
                }
                else if (kind === 'select' && empty && value) {
                    const options = await locator.locator('option:not(:disabled)').evaluateAll(items => items.map(option => ({ label: option.label, value: option.value })));
                    const option = options.find(item => normalize(item.label) === normalize(value) || item.value === value);
                    if (option)
                        await locator.selectOption({ value: option.value }, { timeout: 2500 });
                }
            }
            catch (error) {
                console.warn('[Browser] Could not fill required field %s: %s', label, error);
            }
            // Later fields can be replaced when a selection changes the form.
            remaining = await this.findInvalidRequiredFields(page);
        }
        const missing = [...new Set(remaining.map(field => field.label))];
        const fixed = [...new Set(initial.map(field => field.label))].filter(label => !missing.includes(label));
        return { fixed, missing };
    }
    async getPublicationConfirmation(page) {
        const currentListing = publishedListing(page.url());
        if (currentListing)
            return currentListing;
        const visible = page.locator(':visible');
        const listingLink = page.getByRole('link', { name: /^(?:Ver|Ir al) anuncio$/i }).and(visible).first();
        if (await listingLink.isVisible()) {
            const href = await listingLink.getAttribute('href', { timeout: 500 }).catch(() => null);
            const listing = href && publishedListing(href, page.url());
            if (listing)
                return listing;
        }
        const success = page.getByTestId('success-message').or(page.getByText(PUBLICATION_SUCCESS)).and(visible).first();
        if (await success.isVisible())
            return { success: true };
        const observedSuccess = await page.evaluate(({ source, flags }) => {
            const confirmation = new RegExp(source, flags);
            const popups = (window.__capturedPopups ?? []);
            return popups.some(popup => confirmation.test(popup.text));
        }, { source: PUBLICATION_SUCCESS.source, flags: PUBLICATION_SUCCESS.flags }).catch(() => false);
        if (observedSuccess)
            return { success: true };
    }
    async setupErrorObserver(page) {
        try {
            await page.evaluate(() => {
                window.__capturedPopups = window.__capturedPopups || [];
                if (window.__hasErrorObserver)
                    return;
                window.__hasErrorObserver = true;
                function isRedColor(colorStr) {
                    if (!colorStr)
                        return false;
                    const match = colorStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
                    if (match) {
                        const [_, r, g, b] = match.map(Number);
                        return r >= 150 && r > g + 35 && r > b + 35;
                    }
                    if (colorStr.startsWith('#')) {
                        const hex = colorStr.slice(1);
                        if (hex.length === 6) {
                            const r = parseInt(hex.slice(0, 2), 16);
                            const g = parseInt(hex.slice(2, 4), 16);
                            const b = parseInt(hex.slice(4, 6), 16);
                            return r >= 150 && r > g + 35 && r > b + 35;
                        }
                    }
                    return false;
                }
                function checkNode(node) {
                    if (node.nodeType !== 1)
                        return;
                    const el = node;
                    const text = (el.innerText || el.textContent || '').trim();
                    if (!text || text.length < 2 || text.length > 500)
                        return;
                    // Never treat informational banners, bulky promos, NUEVO badge, or loading states as errors
                    if (/^(nuevo|new)$/i.test(text) || /revisa la informaci|hemos rellenado|detalles por ti|cargando|subiendo|guardando|loading|espera|procesando|productos voluminosos|servicio de env[ií]o|incluye recogida|el coste del servicio|ni lo notar[aá]s|bulky/i.test(text)) {
                        return;
                    }
                    const style = window.getComputedStyle(el);
                    if (!el.getClientRects().length || style.visibility === 'hidden' || style.opacity === '0')
                        return;
                    const role = el.getAttribute('role') || '';
                    const cls = (typeof el.className === 'string' ? el.className : '') + ' ' + (el.getAttribute('class') || '');
                    const tag = el.tagName.toLowerCase();
                    if (/bulky|shipping|header|info|help|badge/i.test(tag) || /bulky|shipping|header|info|help|badge/i.test(cls)) {
                        return;
                    }
                    const isAlertRole = role === 'alert' || role === 'alertdialog';
                    const isAlertTag = /toast|snackbar|alert|notification/.test(tag) && !/banner|bulky/i.test(tag);
                    const isAlertCls = /toast|snackbar|danger|error/i.test(cls) && !/bulky|banner/i.test(cls);
                    const isRedStyled = isRedColor(style.backgroundColor) || isRedColor(style.color) || isRedColor(style.borderColor);
                    const isFloating = (style.position === 'fixed' || style.position === 'absolute') && parseInt(style.zIndex || '0', 10) >= 10;
                    if (isAlertRole || isAlertTag || (isAlertCls && (isRedStyled || isFloating)) || (isRedStyled && isFloating)) {
                        if (text.length > 2) {
                            window.__capturedPopups.push({
                                text,
                                tag,
                                cls,
                                time: Date.now(),
                            });
                        }
                    }
                }
                const observer = new MutationObserver((mutations) => {
                    for (const m of mutations) {
                        for (const node of Array.from(m.addedNodes)) {
                            checkNode(node);
                            if (node.querySelectorAll) {
                                node.querySelectorAll('*').forEach(checkNode);
                            }
                        }
                        if (m.type === 'attributes' && m.target) {
                            checkNode(m.target);
                        }
                    }
                });
                observer.observe(document.body, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ['class', 'style', 'hidden'],
                });
            });
        }
        catch (_) { }
    }
    async getRedPopupOrErrorText(page) {
        try {
            const errorText = await page.evaluate(() => {
                function isRedColor(colorStr) {
                    if (!colorStr)
                        return false;
                    const match = colorStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
                    if (match) {
                        const [_, r, g, b] = match.map(Number);
                        return r >= 150 && r > g + 35 && r > b + 35;
                    }
                    if (colorStr.startsWith('#')) {
                        const hex = colorStr.slice(1);
                        if (hex.length === 6) {
                            const r = parseInt(hex.slice(0, 2), 16);
                            const g = parseInt(hex.slice(2, 4), 16);
                            const b = parseInt(hex.slice(4, 6), 16);
                            return r >= 150 && r > g + 35 && r > b + 35;
                        }
                    }
                    return false;
                }
                function cleanText(t) {
                    if (!t)
                        return '';
                    return t
                        .replace(/[\r\n\t]+/g, ' ')
                        .replace(/\s+/g, ' ')
                        .replace(/\b(cerrar|close)\b/gi, '')
                        .replace(/[✕✖✗×]/g, '')
                        .trim();
                }
                function queryAllDeep(selector, root = document) {
                    let results = Array.from(root.querySelectorAll(selector));
                    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
                    while (walker.nextNode()) {
                        const node = walker.currentNode;
                        if (node.shadowRoot) {
                            results = results.concat(queryAllDeep(selector, node.shadowRoot));
                        }
                    }
                    return results;
                }
                function isIgnoredMessage(t) {
                    if (!t)
                        return true;
                    const trimmed = t.trim();
                    if (/^(nuevo|new|ok|cerrar|close|ver|ayuda)$/i.test(trimmed))
                        return true;
                    return /revisa la informaci|hemos rellenado|detalles por ti|cargando|subiendo|guardando|loading|espera|procesando|productos voluminosos|servicio de env[ií]o|incluye recogida|el coste del servicio|ni lo notar[aá]s|bulky/i.test(t);
                }
                // 1. Check real-time captured popups from MutationObserver (newest first)
                const captured = (window.__capturedPopups || []);
                if (captured.length > 0) {
                    const recent = [...captured].reverse();
                    for (const c of recent) {
                        const cleaned = cleanText(c.text);
                        if (isIgnoredMessage(cleaned))
                            continue;
                        if (cleaned.length > 3 && !/^(aceptar|continuar|guardar|publicar)$/i.test(cleaned)) {
                            return cleaned;
                        }
                    }
                }
                // 2. Scan DOM (including shadow DOM) for visible popup / toast / snackbar / alert
                const popupSelectors = [
                    'walla-toast',
                    'walla-snackbar',
                    'walla-alert',
                    'ts-snackbar',
                    'ts-toast',
                    '[role="alert"]',
                    '[role="alertdialog"]',
                    '[aria-live="assertive"]',
                    '[class*="toast" i]',
                    '[class*="snackbar" i]',
                    '[class*="alert" i]:not([class*="shipping" i]):not([class*="bulky" i])',
                    '[class*="danger" i]',
                    '[class*="error" i]',
                    '[class*="feedback" i]',
                ];
                for (const sel of popupSelectors) {
                    const elements = queryAllDeep(sel);
                    for (const el of elements) {
                        const rect = el.getBoundingClientRect();
                        if (rect.width === 0 || rect.height === 0)
                            continue;
                        const style = window.getComputedStyle(el);
                        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')
                            continue;
                        const text = cleanText(el.innerText || el.textContent || '');
                        if (!text || text.length < 3 || text.length > 500)
                            continue;
                        const bg = style.backgroundColor;
                        const color = style.color;
                        const cls = el.className || '';
                        const hasDangerClass = /danger|error|alert/i.test(String(cls));
                        const hasAlertRole = el.getAttribute('role') === 'alert';
                        if (isRedColor(bg) || isRedColor(color) || hasDangerClass || hasAlertRole) {
                            if (isIgnoredMessage(text))
                                continue;
                            return text;
                        }
                    }
                }
                // 3. Check inline field validation errors (e.g. "Campo obligatorio")
                const allElements = queryAllDeep('*');
                const fieldErrors = [];
                const errorElements = allElements.filter((el) => {
                    if (el.children.length > 0)
                        return false;
                    const text = (el.textContent || '').trim();
                    if (!text || text.length > 80)
                        return false;
                    if (isIgnoredMessage(text))
                        return false;
                    if (!/obligatori[oa]|requerid[oa]|inv[aá]lid[oa]|error|falta|introduce|completa (?:el|este|los) campo/i.test(text))
                        return false;
                    const style = window.getComputedStyle(el);
                    const rect = el.getBoundingClientRect();
                    return (rect.width > 0 &&
                        rect.height > 0 &&
                        style.display !== 'none');
                });
                for (const errEl of errorElements) {
                    const errText = cleanText(errEl.textContent || '');
                    if (isIgnoredMessage(errText))
                        continue;
                    let parent = errEl.parentElement;
                    let label = '';
                    for (let i = 0; i < 4 && parent; i++) {
                        const labelEl = parent.querySelector('label, [class*="label"], [class*="title"], h2, h3, h4, h5, span');
                        if (labelEl && labelEl !== errEl) {
                            const lt = cleanText(labelEl.textContent || '');
                            if (lt && lt.length < 40 && !lt.includes(errText)) {
                                label = lt;
                                break;
                            }
                        }
                        parent = parent.parentElement;
                    }
                    const fullErr = label ? `${label}: ${errText}` : errText;
                    if (!fieldErrors.includes(fullErr)) {
                        fieldErrors.push(fullErr);
                    }
                }
                if (fieldErrors.length > 0) {
                    const joined = fieldErrors.join(', ');
                    if (isIgnoredMessage(joined))
                        return null;
                    return joined;
                }
                return null;
            });
            return errorText;
        }
        catch (_) {
            return null;
        }
    }
    // ─── Auth ────────────────────────────────────────────────────────────────────
    async isLoggedIn() {
        const page = this.getPage();
        try {
            await page.goto('https://es.wallapop.com/app/you', { waitUntil: 'domcontentloaded', timeout: 20000 });
            await this.randomDelay(1500, 2500);
            await this.acceptCookies(page);
            await this.dismissPopups(page);
            const currentUrl = page.url();
            if (currentUrl.includes('/auth/') ||
                currentUrl.includes('login') ||
                currentUrl.includes('signin') ||
                currentUrl.includes('onboarding') ||
                currentUrl.includes('accounts.wallapop.com')) {
                console.log('[Browser] isLoggedIn: false (redirected to: %s)', currentUrl);
                return false;
            }
            const hasLoginPrompt = await page
                .locator('text="Regístrate o inicia sesión", text="Inicia sesión o regístrate", button:has-text("Iniciar sesión")')
                .first()
                .isVisible({ timeout: 3000 })
                .catch(() => false);
            if (hasLoginPrompt) {
                console.log('[Browser] isLoggedIn: false (login prompt visible)');
                return false;
            }
            console.log('[Browser] isLoggedIn: true');
            return true;
        }
        catch (err) {
            console.error('[Browser] isLoggedIn error:', err);
            return false;
        }
    }
    async login(email, password) {
        const page = this.getPage();
        try {
            console.log('[Browser] Attempting login for %s', email);
            await page.goto('https://es.wallapop.com/auth/onboarding', { waitUntil: 'domcontentloaded', timeout: 30000 });
            await this.randomDelay(1500, 2500);
            // Accept cookies & dismiss popups
            await this.acceptCookies(page);
            await this.dismissPopups(page);
            // Click "Iniciar sesión con email"
            console.log('[Browser] Looking for "Iniciar sesión con email"...');
            const emailBtn = page.getByText('Iniciar sesión con email', { exact: false }).first();
            const altBtn = page.locator('walla-button, button, a').filter({ hasText: /email/i }).first();
            if (await emailBtn.isVisible({ timeout: 6000 }).catch(() => false)) {
                console.log('[Browser] Clicking "Iniciar sesión con email" via getByText');
                await emailBtn.click({ force: true });
                await this.randomDelay(2000, 3000);
            }
            else if (await altBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
                console.log('[Browser] Clicking "Iniciar sesión con email" via filter');
                await altBtn.click({ force: true });
                await this.randomDelay(2000, 3000);
            }
            await this.acceptCookies(page);
            await this.dismissPopups(page);
            // Fill username (Keycloak uses input#username / input[name="username"])
            const usernameField = page.locator('input#username, input[name="username"], input[type="email"]').first();
            await usernameField.waitFor({ state: 'visible', timeout: 20000 });
            console.log('[Browser] Filling username: %s', email);
            await usernameField.fill(email);
            await this.randomDelay(400, 800);
            // Fill password
            const passwordField = page.locator('input#password, input[name="password"]').first();
            await passwordField.waitFor({ state: 'visible', timeout: 10000 });
            console.log('[Browser] Filling password...');
            await passwordField.fill(password);
            await this.randomDelay(400, 800);
            // Submit
            const submitBtn = page
                .locator('button:has-text("Acceder a Wallapop"), button[type="submit"], input[type="submit"]')
                .first();
            if (await submitBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
                console.log('[Browser] Clicking submit button ("Acceder a Wallapop")...');
                await submitBtn.click();
            }
            else {
                console.log('[Browser] Submit button not found, pressing Enter...');
                await passwordField.press('Enter');
            }
            // Wait for redirect or user verification (up to 120s in visible mode)
            const maxWait = this.isHeadless ? 15000 : 120000;
            console.log('[Browser] Waiting for login completion (max %ds)...', maxWait / 1000);
            const startTime = Date.now();
            let success = false;
            while (Date.now() - startTime < maxWait) {
                await page.waitForTimeout(2500);
                const currentUrl = page.url();
                // If returned to es.wallapop.com and left accounts/auth
                if (currentUrl.includes('es.wallapop.com') &&
                    !currentUrl.includes('/auth/') &&
                    !currentUrl.includes('onboarding') &&
                    !currentUrl.includes('login') &&
                    !currentUrl.includes('accounts.wallapop.com')) {
                    success = true;
                    break;
                }
                const blockedEl = page.locator('text="Inicio de sesión no disponible", text="no disponible"').first();
                if (await blockedEl.isVisible().catch(() => false)) {
                    console.warn('[Browser] Wallapop blocked login: "Inicio de sesión no disponible". Manual login or cookie import required.');
                    break;
                }
                const errorEl = page.locator('.alert-error, [data-testid*="error"], #input-error-password, #input-error-username').first();
                if (await errorEl.isVisible().catch(() => false)) {
                    const errText = await errorEl.textContent().catch(() => '');
                    if (errText) {
                        console.warn('[Browser] Login error message on page: %s', errText.trim());
                    }
                }
            }
            if (success) {
                // Persist session
                await this.randomDelay(2000, 3000);
                await this.context.storageState({ path: COOKIES_PATH });
                console.log('[Browser] Login successful, session saved to %s', COOKIES_PATH);
            }
            else {
                console.warn('[Browser] Login appears to have failed or requires verification');
                await this.screenshot('login-failed');
            }
            return success;
        }
        catch (err) {
            console.error('[Browser] Login error:', err);
            await this.screenshot('login-error');
            return false;
        }
    }
    // ─── Publishing ──────────────────────────────────────────────────────────────
    async publishProduct(product) {
        const page = await this.ensurePage();
        let lastNetworkError;
        let confirmedResponse;
        let submitting = false;
        const responseListener = async (response) => {
            if (!submitting || response.request().method() !== 'POST')
                return;
            const endpoint = new URL(response.url());
            if (!/(^|\.)wallapop\.com$/i.test(endpoint.hostname) ||
                !/^\/(?:api\/)?(?:v\d+\/)?(?:catalog\/)?(?:items|listings)(?:\/(?:(?:[\w-]+\/)?publish|create))?\/?$/i.test(endpoint.pathname))
                return;
            const body = await response.json().catch(() => undefined);
            if (response.status() === 200 || response.status() === 201) {
                const state = body?.status ?? body?.item?.status ?? body?.data?.status;
                if (body?.success === false || /^(draft|pending|unpublished)$/i.test(state ?? ''))
                    return;
                const link = response.headers().location || body?.url || body?.data?.url;
                const listing = typeof link === 'string' ? publishedListing(link, response.url()) : undefined;
                const id = body?.id ?? body?.itemId ?? body?.item_id ?? body?.item?.id ?? body?.data?.id;
                if (listing)
                    confirmedResponse = listing;
                else if ((typeof id === 'string' && /^[\w-]+$/.test(id)) || typeof id === 'number') {
                    confirmedResponse = { success: true, wallapopId: String(id) };
                }
                else if (response.status() === 201) {
                    confirmedResponse = { success: true };
                }
            }
            else if (response.status() >= 400) {
                const message = body?.message || body?.error || body?.detail || body?.errors;
                lastNetworkError = typeof message === 'string' ? message :
                    message ? JSON.stringify(message) : 'Wallapop devolvió un error al publicar (HTTP ' + response.status() + ')';
            }
        };
        page.on('response', responseListener);
        try {
            console.log('[Browser] Publishing product: %s (%s)', product.id, product.title);
            // Parse images
            let images = [];
            try {
                images = JSON.parse(product.images);
            }
            catch (_) {
                images = [];
            }
            // ── Navigate to upload page ──────────────────────────────────────────
            await page.goto('https://es.wallapop.com/app/catalog/upload', {
                waitUntil: 'domcontentloaded',
                timeout: 30000,
            });
            await this.randomDelay(2000, 3000);
            await this.setupErrorObserver(page);
            // Dismiss cookie banner & any popups immediately
            await this.acceptCookies(page);
            await this.dismissPopups(page);
            // Handle possible login redirect
            if (page.url().includes('login') ||
                page.url().includes('signin') ||
                page.url().includes('/auth/') ||
                page.url().includes('onboarding')) {
                console.warn('[Browser] Redirected to auth during publish — not logged in');
                await this.screenshot(`publish-not-logged-in-${product.id}`);
                return {
                    success: false,
                    error: 'Потрібна авторизація на Wallapop. Перевірте логін та пароль або виконайте вхід.',
                };
            }
            // ── Step 1: Select item type ("Algo que ya no necesito") ─────────────
            const itemTypeBtn = page
                .locator('text="Algo que ya no necesito", text="Algo que ya no uso", [data-testid*="consumer-goods"]')
                .or(page.getByText(/Algo que ya no/i))
                .first();
            await itemTypeBtn.waitFor({ state: 'visible', timeout: 15000 });
            console.log('[Browser] Selecting item type: Algo que ya no necesito');
            await itemTypeBtn.click();
            await this.randomDelay(1500, 2500);
            await this.acceptCookies(page);
            await this.dismissPopups(page);
            // ── Step 2: Product summary input ───────────────────────────────────
            console.log('[Browser] Waiting for summary input ("Resumen del producto")...');
            const summaryInput = page
                .locator('textarea')
                .or(page.getByPlaceholder(/Resumen/i))
                .or(page.locator('input[type="text"]').last())
                .first();
            await summaryInput.waitFor({ state: 'visible', timeout: 15000 });
            await summaryInput.scrollIntoViewIfNeeded();
            await summaryInput.click();
            // User explicit instruction: "в категории указывай только название категории, titulo не добавляй"
            let summaryText = '';
            if (product.subcategory && product.subcategory.trim() && product.subcategory.toLowerCase() !== 'auto') {
                summaryText = product.subcategory.trim().slice(0, 50);
            }
            else if (product.category && product.category.trim() && product.category.toLowerCase() !== 'auto') {
                summaryText = product.category.trim().slice(0, 50);
            }
            else {
                summaryText = product.title.trim().slice(0, 50);
            }
            console.log('[Browser] Filling summary: %s', summaryText);
            await summaryInput.fill(summaryText);
            await this.randomDelay(800, 1500);
            const continueSummary = page.getByRole('button', { name: /Continuar/i }).first();
            await continueSummary.waitFor({ state: 'visible', timeout: 5000 });
            console.log('[Browser] Clicking Continuar after summary...');
            await continueSummary.click();
            await this.randomDelay(2000, 3000);
            await this.acceptCookies(page);
            await this.dismissPopups(page);
            // ── Step 3: Upload images ────────────────────────────────────────────
            if (images.length > 0) {
                const absolutePaths = images.map(uploads_1.resolveUploadedPhoto).filter((p) => p !== null);
                if (absolutePaths.length > 0) {
                    console.log('[Browser] Uploading %d images...', absolutePaths.length);
                    const fileInput = page.locator('input[type="file"]').first();
                    await fileInput.waitFor({ state: 'attached', timeout: 15000 });
                    await fileInput.setInputFiles(absolutePaths);
                    console.log('[Browser] Images attached (%d files). Waiting for Wallapop to process photos and enable Continuar...', absolutePaths.length);
                    const continueBtn = page.getByRole('button', { name: /Continuar/i }).last();
                    let btnClicked = false;
                    // Poll up to 45 seconds for photos to finish uploading and Continuar to be enabled
                    for (let sec = 0; sec < 45; sec++) {
                        await this.randomDelay(1000, 1000);
                        if (await continueBtn.isVisible().catch(() => false) && await continueBtn.isEnabled().catch(() => false)) {
                            console.log('[Browser] Continuar button is now enabled (after %d s). Clicking...', sec + 1);
                            await continueBtn.scrollIntoViewIfNeeded().catch(() => null);
                            await continueBtn.click({ force: true });
                            btnClicked = true;
                            await this.randomDelay(2000, 3000);
                            break;
                        }
                    }
                    if (!btnClicked) {
                        console.log('[Browser] Polling finished. Attempting to click any enabled Continuar button...');
                        const continueButtons = page.getByRole('button', { name: /Continuar/i });
                        const count = await continueButtons.count().catch(() => 0);
                        for (let i = count - 1; i >= 0; i--) {
                            const btn = continueButtons.nth(i);
                            if (await btn.isEnabled().catch(() => false)) {
                                console.log('[Browser] Clicking Continuar after photo upload (index %d)...', i);
                                await btn.click({ force: true });
                                btnClicked = true;
                                await this.randomDelay(2000, 3000);
                                break;
                            }
                        }
                    }
                }
            }
            await this.acceptCookies(page);
            await this.dismissPopups(page);
            try {
                await this.selectFirstCategory(page);
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                console.error('[Browser] Wallapop category selection failed: %s', message);
                await this.screenshot('publish-category-' + product.id);
                return { success: false, error: message, failedAt: 'category' };
            }
            await this.acceptCookies(page);
            await this.dismissPopups(page);
            await this.setupErrorObserver(page);
            // ── Step 5: Title (Título*) ──────────────────────────────────────────
            // User instruction: "в titulo нужно добавлять titulo"
            const titleInput = page
                .locator('input#title, input[name="title"], input[placeholder*="Título" i], input[placeholder*="Title" i]')
                .or(page.locator('text="Título*", text="Title*"').locator('xpath=ancestor::walla-text-input//input | ..//input'))
                .first();
            if (await titleInput.isVisible({ timeout: 5000 }).catch(() => false)) {
                const existingTitle = (await titleInput.inputValue().catch(() => '')).trim();
                if (existingTitle) {
                    console.log('[Browser] Title already auto-filled by Wallapop (%s), keeping it.', existingTitle);
                }
                else {
                    await titleInput.scrollIntoViewIfNeeded();
                    await titleInput.click({ force: true });
                    console.log('[Browser] Filling title: %s', product.title);
                    await titleInput.fill(product.title.slice(0, 50));
                    await this.randomDelay(400, 800);
                }
            }
            else {
                console.warn('[Browser] Title input not found on page');
            }
            // ── Step 6: Description (Descripción*) ──────────────────────────────
            // Keep auto-filled description from Wallapop if present; only fill when empty
            const descInput = page
                .locator('textarea#description, textarea[name="description"], textarea[placeholder*="descripción" i], textarea[placeholder*="description" i]')
                .or(page.locator('text="Descripción*", text="Description*"').locator('xpath=ancestor::walla-text-input//textarea | ..//textarea'))
                .first();
            if (await descInput.isVisible({ timeout: 5000 }).catch(() => false)) {
                const existingDesc = (await descInput.inputValue().catch(() => '')).trim();
                if (existingDesc) {
                    console.log('[Browser] Description already auto-filled by Wallapop (%d chars), keeping it.', existingDesc.length);
                }
                else {
                    await descInput.scrollIntoViewIfNeeded();
                    await descInput.click({ force: true });
                    console.log('[Browser] Filling description: %s...', product.description.slice(0, 40));
                    await descInput.fill(product.description.slice(0, 640));
                    await this.randomDelay(400, 800);
                }
            }
            else {
                console.warn('[Browser] Description textarea not found on page');
            }
            // ── Step 7: Condition (Estado*) ──────────────────────────────────────
            await this.selectCondition(page, product.condition);
            // ── Step 7.2: Price (Precio*) ────────────────────────────────────────
            console.log('[Browser] Filling price: %s', product.price);
            let priceFilled = false;
            // Method 1: Target specifically via labels and localized field containers (excluding type="search")
            try {
                const priceInputLocator = page
                    .locator('input#price_amount, input[name="price_amount"]')
                    .or(page.getByLabel(/^Precio/i))
                    .or(page.locator('label:has-text("Precio") ~ input, label:has-text("Precio") input'))
                    .or(page.locator('[class*="price" i] input:not([type="search"]), [id*="price" i] input:not([type="search"])'))
                    .or(page
                    .locator('text=/^\\s*Precio\\s*\\*?\\s*$/i')
                    .locator('xpath=ancestor::*[contains(@class, "field") or contains(@class, "input") or contains(@class, "cell") or contains(@class, "col") or contains(@class, "group")][1]//input[not(@type="search")]'))
                    .first();
                if (await priceInputLocator.isVisible({ timeout: 4000 }).catch(() => false)) {
                    await priceInputLocator.scrollIntoViewIfNeeded();
                    await priceInputLocator.click({ force: true });
                    await priceInputLocator.fill('');
                    await priceInputLocator.pressSequentially(String(product.price), { delay: 40 });
                    await priceInputLocator.press('Tab');
                    console.log('[Browser] Filled price via locator: %s', product.price);
                    priceFilled = true;
                    await this.randomDelay(400, 800);
                }
            }
            catch (e) {
                console.warn('[Browser] Error with priceInputLocator:', e);
            }
            // Method 2: In-browser deep DOM evaluation (Shadow DOM + nearby element traversal)
            if (!priceFilled) {
                priceFilled = await page.evaluate((priceValue) => {
                    function queryAllDeep(selector, root = document) {
                        let results = Array.from(root.querySelectorAll(selector));
                        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
                        while (walker.nextNode()) {
                            const node = walker.currentNode;
                            if (node.shadowRoot) {
                                results = results.concat(queryAllDeep(selector, node.shadowRoot));
                            }
                        }
                        return results;
                    }
                    const allElements = queryAllDeep('*');
                    const labelEl = allElements.find((el) => {
                        if (el.children.length > 2)
                            return false;
                        const t = (el.textContent || '').trim();
                        return /^Precio\s*\*?$/i.test(t);
                    });
                    if (labelEl) {
                        let parent = labelEl.parentElement;
                        for (let i = 0; i < 5 && parent; i++) {
                            const input = parent.querySelector('input:not([type="hidden"]):not([type="search"])');
                            if (input) {
                                input.scrollIntoView({ block: 'center' });
                                input.focus();
                                input.value = '';
                                input.value = String(priceValue);
                                input.dispatchEvent(new Event('input', { bubbles: true }));
                                input.dispatchEvent(new Event('change', { bubbles: true }));
                                input.blur();
                                return true;
                            }
                            parent = parent.parentElement;
                        }
                    }
                    // Fallback: look for input with currency symbol '€' or 'Precio' in its container
                    const inputs = queryAllDeep('input:not([type="hidden"]):not([type="search"])');
                    for (const inp of inputs) {
                        const parent = inp.closest('div, [class*="field"], [class*="input"], section');
                        if (parent && /€|Precio/i.test(parent.textContent || '')) {
                            inp.scrollIntoView({ block: 'center' });
                            inp.focus();
                            inp.value = String(priceValue);
                            inp.dispatchEvent(new Event('input', { bubbles: true }));
                            inp.dispatchEvent(new Event('change', { bubbles: true }));
                            inp.blur();
                            return true;
                        }
                    }
                    return false;
                }, product.price).catch(() => false);
                if (priceFilled) {
                    console.log('[Browser] Filled price via evaluate DOM lookup: %s', product.price);
                    await this.randomDelay(400, 800);
                }
                else {
                    console.warn('[Browser] Price input could not be filled');
                }
            }
            // ── Step 7.5: Weight / Package Size / Shipping ("Elige un tamaño" / "¿Cuánto pesa?") ────
            const weightLabelsMap = {
                '0-1kg': ['0 a 1 kg', '0 - 1 kg', 'Hasta 2 kg', '0 a 2 kg', '0 - 2 kg', 'Pequeño', 'Pequeña', '1 a 2 kg', '1 - 2 kg'],
                '1-2kg': ['1 a 2 kg', '1 - 2 kg', 'Hasta 2 kg', '0 a 2 kg', '0 - 2 kg', '0 a 1 kg', 'Pequeño'],
                '2-5kg': ['2 a 5 kg', '2 - 5 kg', 'De 2 a 5 kg', 'Mediano', 'Mediana', '2-5 kg'],
                '5-10kg': ['5 a 10 kg', '5 - 10 kg', 'De 5 a 10 kg', 'Grande', '5-10 kg'],
                '10-20kg': ['10 a 20 kg', '10 - 20 kg', 'Extra grande', '10-20 kg'],
                '20-30kg': ['20 a 30 kg', '20 - 30 kg', 'De 20 a 30 kg', '20-30 kg'],
            };
            const weightIndexMap = {
                '0-1kg': 0,
                '1-2kg': 1,
                '2-5kg': 2,
                '5-10kg': 3,
                '10-20kg': 4,
                '20-30kg': 5,
            };
            const targetWeightLabels = weightLabelsMap[product.weight || ''] || [
                '0 a 1 kg',
                'Hasta 2 kg',
                '0 a 2 kg',
                'Pequeño',
                '1 a 2 kg',
                '2 a 5 kg',
            ];
            const targetWeightIndex = (product.weight && weightIndexMap[product.weight] !== undefined)
                ? weightIndexMap[product.weight]
                : 0;
            console.log('[Browser] Handling package size / weight: %s (preferred labels: %s, index: %d)', product.weight || 'default', targetWeightLabels.join(', '), targetWeightIndex);
            // Phase 0: Scroll down towards shipping / size section
            const shippingSectionEl = page
                .locator('#itemSizeTitle, #standardDescription1, input#delivery, text=/Tamaño del producto|Elige un tama[ñn]o|detalle necesario para activar la opci[oó]n de env[ií]o|Opciones de env[ií]o|¿Cu[aá]nto pesa\?|Tama[ñn]o del paquete/i')
                .first();
            if (await shippingSectionEl.isVisible({ timeout: 5000 }).catch(() => false)) {
                await shippingSectionEl.scrollIntoViewIfNeeded();
                await this.randomDelay(400, 700);
            }
            // Phase 1: FIRST choose "Estándar" if present ("в котором нужно выбрать Estándar после чего нужно выбрать вес")
            await this.selectEstandarShipping(page);
            // Phase 2: Check if "Elige un tamaño" or shipping dropdown needs to be clicked/opened first
            let sizeSelectorOpened = false;
            const sizeTrigger = page
                .locator('walla-dropdown')
                .filter({ hasText: /tama[ñn]o|env[ií]o|peso|cu[aá]nto pesa/i })
                .locator('div[role="button"], .walla-dropdown__inner-input, [class*="inner"]')
                .or(page.locator('walla-dropdown[label*="tamaño" i], walla-dropdown[label*="envío" i], walla-dropdown[label*="peso" i]').locator('div[role="button"], .walla-dropdown__inner-input, [class*="inner"]'))
                .or(page.locator('text=/Elige un tama[ñn]o/i'))
                .or(page.locator('text=/detalle necesario para activar la opci[oó]n de env[ií]o/i'))
                .first();
            if (await sizeTrigger.isVisible({ timeout: 3000 }).catch(() => false)) {
                console.log('[Browser] Clicking "Elige un tamaño" / shipping selector to open options...');
                await sizeTrigger.scrollIntoViewIfNeeded();
                await sizeTrigger.click({ force: true }).catch(() => null);
                sizeSelectorOpened = true;
                await this.randomDelay(800, 1500);
            }
            else {
                // Deep search for clickable element containing "Elige un tamaño"
                sizeSelectorOpened = await page.evaluate(() => {
                    function queryAllDeep(selector, root = document) {
                        let results = Array.from(root.querySelectorAll(selector));
                        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
                        while (walker.nextNode()) {
                            const node = walker.currentNode;
                            if (node.shadowRoot) {
                                results = results.concat(queryAllDeep(selector, node.shadowRoot));
                            }
                        }
                        return results;
                    }
                    const allEls = queryAllDeep('*');
                    for (const el of allEls) {
                        const txt = (el.textContent || '').trim().toLowerCase();
                        if (txt.includes('elige un tamaño') || txt.includes('activar la opción de envío')) {
                            // Click container or button
                            const btn = el.closest('walla-dropdown, div[role="button"], button, [class*="card"], [class*="cell"], [class*="row"]') || el;
                            btn.scrollIntoView({ block: 'center' });
                            btn.click();
                            return true;
                        }
                    }
                    return false;
                }).catch(() => false);
                if (sizeSelectorOpened) {
                    console.log('[Browser] Deep-clicked "Elige un tamaño" element.');
                    await this.randomDelay(800, 1500);
                }
            }
            // Phase 3: Select the target size/weight option
            let sizeSelected = false;
            // 3A: Playwright locators for open dropdown / modal / bottom-sheet items
            for (const label of targetWeightLabels) {
                const optionEl = page
                    .locator('walla-floating-area:not([class*="hidden"]) walla-dropdown-item, walla-dropdown-item, [role="option"], [role="radio"], .walla-dropdown-item')
                    .filter({ hasText: new RegExp(label.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&'), 'i') })
                    .or(page.getByText(label, { exact: false }))
                    .first();
                if (await optionEl.isVisible({ timeout: 1500 }).catch(() => false)) {
                    console.log('[Browser] Found size/weight option: "%s"', label);
                    await optionEl.scrollIntoViewIfNeeded();
                    await optionEl.click({ force: true });
                    sizeSelected = true;
                    await this.randomDelay(500, 900);
                    break;
                }
            }
            // 3B: If radio button is present
            if (!sizeSelected) {
                try {
                    const radioNth = page.locator('input[type="radio"]').nth(targetWeightIndex);
                    if (await radioNth.isVisible({ timeout: 1500 }).catch(() => false)) {
                        await radioNth.scrollIntoViewIfNeeded();
                        await radioNth.check({ force: true });
                        console.log('[Browser] Checked radio input directly at index %d', targetWeightIndex);
                        sizeSelected = true;
                        await this.randomDelay(400, 800);
                    }
                }
                catch (_) { }
            }
            // 3C: Deep shadow DOM traversal evaluate
            if (!sizeSelected) {
                sizeSelected = await page.evaluate(({ labels, index }) => {
                    function queryAllDeep(selector, root = document) {
                        let results = Array.from(root.querySelectorAll(selector));
                        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
                        while (walker.nextNode()) {
                            const node = walker.currentNode;
                            if (node.shadowRoot) {
                                results = results.concat(queryAllDeep(selector, node.shadowRoot));
                            }
                        }
                        return results;
                    }
                    // Search in options, buttons, labels
                    const candidates = queryAllDeep('walla-dropdown-item, [role="option"], [role="radio"], label, button, li, .walla-item');
                    for (const label of labels) {
                        const match = candidates.find((el) => {
                            const t = (el.textContent || '').trim().toLowerCase();
                            return t.includes(label.toLowerCase());
                        });
                        if (match) {
                            match.scrollIntoView({ block: 'center' });
                            match.click();
                            match.parentElement?.click();
                            return true;
                        }
                    }
                    // If radios exist
                    const radios = queryAllDeep('input[type="radio"]');
                    if (radios.length > index) {
                        const r = radios[index];
                        r.scrollIntoView({ block: 'center' });
                        r.click();
                        r.checked = true;
                        r.dispatchEvent(new Event('change', { bubbles: true }));
                        r.dispatchEvent(new Event('input', { bubbles: true }));
                        r.closest('label')?.click();
                        return true;
                    }
                    // Or any element containing weight string
                    const all = queryAllDeep('*');
                    for (const label of labels) {
                        const el = all.find((e) => {
                            if (e.children.length > 2)
                                return false;
                            const t = (e.textContent || '').trim().toLowerCase();
                            return t === label.toLowerCase() || t.startsWith(label.toLowerCase());
                        });
                        if (el) {
                            el.scrollIntoView({ block: 'center' });
                            el.click();
                            el.parentElement?.click();
                            return true;
                        }
                    }
                    return false;
                }, { labels: targetWeightLabels, index: targetWeightIndex }).catch(() => false);
                if (sizeSelected) {
                    console.log('[Browser] Deep-selected size option successfully.');
                    await this.randomDelay(500, 900);
                }
            }
            // Phase 4: If there is an "Aplicar" / "Guardar" / "Aceptar" button in the modal/sheet, click it
            const modalConfirmBtn = page
                .locator('walla-dialog, walla-modal, [class*="modal"], [class*="drawer"], [class*="sheet"], walla-floating-area')
                .locator('button:has-text("Guardar"), button:has-text("Aplicar"), button:has-text("Aceptar"), button:has-text("Confirmar")')
                .first();
            if (await modalConfirmBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
                console.log('[Browser] Clicking modal confirmation button for size selection...');
                await modalConfirmBtn.click({ force: true }).catch(() => null);
                await this.randomDelay(400, 800);
            }
            await this.randomDelay(800, 1500);
            // Ensure "Estándar" (#delivery) remains selected before clicking Publicar
            await this.selectEstandarShipping(page);
            const publishButton = page.getByRole('button', { name: /^Publicar(?: anuncio| producto)?$/i })
                .and(page.locator(':visible')).last();
            const clickPublish = async () => {
                await publishButton.waitFor({ timeout: 5000 });
                await page.evaluate(() => {
                    window.__capturedPopups = [];
                });
                lastNetworkError = undefined;
                submitting = true;
                await publishButton.click({ timeout: 5000 });
            };
            const fieldsError = (missing) => 'Revisa los campos obligatorios: ' + missing.join(', ');
            // Selecting a dropdown can add or reset fields. Verify the current form before submitting.
            for (let pass = 0; pass < 2; pass++) {
                const { fixed, missing } = await this.ensureRequiredFieldsFilled(page, product);
                if (fixed.length)
                    console.log('[Browser] Filled required fields: %s', fixed.join(', '));
                if (!missing.length)
                    break;
            }
            const missing = (await this.findInvalidRequiredFields(page)).map(field => field.label);
            if (missing.length) {
                await this.screenshot('publish-required-fields-' + product.id);
                return { success: false, error: fieldsError([...new Set(missing)]) };
            }
            await clickPublish();
            let deadline = Date.now() + 30000;
            let retried = false;
            let previousValidation;
            while (Date.now() < deadline) {
                const confirmation = await this.getPublicationConfirmation(page) || confirmedResponse;
                if (confirmation)
                    return confirmation;
                const popup = await this.getRedPopupOrErrorText(page);
                if (popup !== previousValidation)
                    previousValidation = undefined;
                const error = lastNetworkError || (popup === previousValidation ? undefined : popup);
                if (error) {
                    if (!retried && /obligatori|requerid|falta|completa|campo/i.test(error)) {
                        retried = true;
                        const { fixed, missing } = await this.ensureRequiredFieldsFilled(page, product);
                        if (missing.length) {
                            await this.screenshot('publish-required-fields-' + product.id);
                            return { success: false, error: fieldsError(missing) };
                        }
                        if (fixed.length) {
                            const alreadyConfirmed = await this.getPublicationConfirmation(page) || confirmedResponse;
                            if (alreadyConfirmed)
                                return alreadyConfirmed;
                            previousValidation = popup ?? undefined;
                            await clickPublish();
                            deadline = Date.now() + 30000;
                            continue;
                        }
                    }
                    await this.screenshot('publish-error-' + product.id);
                    return { success: false, error };
                }
                await page.waitForTimeout(250);
            }
            const confirmation = await this.getPublicationConfirmation(page) || confirmedResponse;
            if (confirmation)
                return confirmation;
            await this.screenshot('publish-ambiguous-' + product.id);
            return {
                success: false,
                error: lastNetworkError || await this.getRedPopupOrErrorText(page) || 'Wallapop no confirmó la publicación del anuncio.',
            };
        }
        catch (err) {
            if (submitting) {
                const confirmation = await this.getPublicationConfirmation(page).catch(() => undefined) || confirmedResponse;
                if (confirmation)
                    return confirmation;
            }
            const popupErr = await this.getRedPopupOrErrorText(page).catch(() => null);
            const rawMsg = err instanceof Error ? err.message : String(err);
            const errorMsg = popupErr || lastNetworkError || rawMsg;
            console.error('[Browser] publishProduct error:', errorMsg);
            await this.screenshot(`publish-exception-${product.id}`);
            return { success: false, error: errorMsg };
        }
        finally {
            page.off('response', responseListener);
        }
    }
}
// Export singleton
exports.browserService = new BrowserService();
exports.default = exports.browserService;
