require('dotenv').config();
const express = require('express');
const mysql = require('mysql2/promise');
const crypto = require('crypto');
const path = require('path');
const { Telegraf, Markup } = require('telegraf');
const SEED_QUESTIONS = require('./seed_questions');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Health-check endpoint (Render va UptimeRobot uchun)
app.get('/health', (req, res) => res.status(200).send('OK'));

const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASS,
    database: process.env.DB_NAME,
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    waitForConnections: true,
    connectionLimit: 10,
    connectTimeout: 20000
});

const bot = new Telegraf(process.env.BOT_TOKEN);

async function initDB() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
            id INT AUTO_INCREMENT PRIMARY KEY,
            telegram_id BIGINT UNIQUE NOT NULL,
            full_name VARCHAR(255) DEFAULT '',
            username VARCHAR(100) DEFAULT '',
            photo_url TEXT,
            stars INT DEFAULT 0,
            best_iq INT DEFAULT 0,
            tests_count INT DEFAULT 0,
            referrals_count INT DEFAULT 0,
            referred_by BIGINT NULL,
            is_banned TINYINT(1) DEFAULT 0,
            ban_until DATETIME NULL,
            last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS cards (
            id INT AUTO_INCREMENT PRIMARY KEY,
            telegram_id BIGINT NOT NULL,
            card_number VARCHAR(25) UNIQUE NOT NULL,
            card_name VARCHAR(60) DEFAULT 'IQ Pay Card',
            card_theme VARCHAR(30) DEFAULT 'ocean',
            balance INT DEFAULT 0,
            is_admin_card TINYINT(1) DEFAULT 0,
            is_primary TINYINT(1) DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS transfers (
            id INT AUTO_INCREMENT PRIMARY KEY,
            sender_id BIGINT NOT NULL,
            sender_card VARCHAR(25) NOT NULL,
            receiver_id BIGINT NOT NULL,
            receiver_card VARCHAR(25) NOT NULL,
            receiver_name VARCHAR(255) DEFAULT '',
            amount INT NOT NULL,
            fee_amount INT DEFAULT 0,
            transfer_type VARCHAR(20) DEFAULT 'p2p',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS questions (
            id INT AUTO_INCREMENT PRIMARY KEY,
            difficulty VARCHAR(20) NOT NULL,
            stage INT DEFAULT 1,
            question_text TEXT NOT NULL,
            options_json JSON NOT NULL,
            correct_index INT NOT NULL,
            stars_reward INT DEFAULT 10
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS withdrawals (
            id INT AUTO_INCREMENT PRIMARY KEY,
            telegram_id BIGINT NOT NULL,
            full_name VARCHAR(255) DEFAULT '',
            target_username VARCHAR(100) NOT NULL,
            amount INT NOT NULL,
            status VARCHAR(20) DEFAULT 'pending',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS settings (
            setting_key VARCHAR(100) PRIMARY KEY,
            setting_value TEXT
        )
    `);

    await pool.query(`CREATE TABLE IF NOT EXISTS mandatory_channels (
            id INT AUTO_INCREMENT PRIMARY KEY,
            title VARCHAR(150) DEFAULT 'Kanal',
            channel_username VARCHAR(150) NOT NULL,
            invite_link VARCHAR(255) DEFAULT '',
            is_active TINYINT(1) DEFAULT 1
        )`);
        await pool.query("ALTER TABLE mandatory_channels ADD COLUMN title VARCHAR(150) DEFAULT 'Kanal'").catch(() => {});
        await pool.query("ALTER TABLE mandatory_channels ADD COLUMN invite_link VARCHAR(255) DEFAULT ''").catch(() => {});
        await pool.query("ALTER TABLE mandatory_channels ADD COLUMN is_active TINYINT(1) DEFAULT 1").catch(() => {});

        await pool.query(`CREATE TABLE IF NOT EXISTS promo_codes (
            id INT AUTO_INCREMENT PRIMARY KEY,
            code VARCHAR(64) UNIQUE NOT NULL,
            reward INT NOT NULL DEFAULT 10,
            max_uses INT NOT NULL DEFAULT 100,
            used_count INT NOT NULL DEFAULT 0,
            expires_at DATETIME NULL,
            is_active TINYINT(1) DEFAULT 1,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);

        await pool.query(`CREATE TABLE IF NOT EXISTS promo_uses (
            id INT AUTO_INCREMENT PRIMARY KEY,
            promo_id INT NOT NULL,
            telegram_id BIGINT NOT NULL,
            used_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uniq_promo_user (promo_id, telegram_id)
        )`);
        await pool.query("ALTER TABLE mandatory_channels ADD COLUMN title VARCHAR(150) DEFAULT 'Kanal'").catch(() => {});
        await pool.query("ALTER TABLE mandatory_channels ADD COLUMN invite_link VARCHAR(255) DEFAULT ''").catch(() => {});
        await pool.query("ALTER TABLE mandatory_channels ADD COLUMN is_active TINYINT(1) DEFAULT 1").catch(() => {});
        await pool.query("ALTER TABLE mandatory_channels ADD COLUMN title VARCHAR(150) DEFAULT 'Kanal'").catch(() => {});
        await pool.query("ALTER TABLE mandatory_channels ADD COLUMN invite_link VARCHAR(255) DEFAULT ''").catch(() => {});

    const defaultSettings = [
        ['admin_pass', process.env.ADMIN_PASS || 'admin123'],
        ['min_withdraw', '50'],
        ['min_referrals', '5'],
        ['referral_bonus', '15'],
        ['own_transfer_fee', '0'],
        ['p2p_transfer_fee', '5'],
        ['sub_required', '0'],
        ['bot_username', ''],
        ['proof_channel', ''],
        ['admin_telegram_id', '']
    ];
    for (const [k, v] of defaultSettings) {
        await pool.query('INSERT IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)', [k, v]);
    }

    const [[row]] = await pool.query('SELECT COUNT(*) AS cnt FROM questions');
    if (row.cnt === 0 && Array.isArray(SEED_QUESTIONS)) {
        for (const [diff, stage, q, opts, ans, stars] of SEED_QUESTIONS) {
            await pool.query(
                'INSERT INTO questions (difficulty, stage, question_text, options_json, correct_index, stars_reward) VALUES (?, ?, ?, ?, ?, ?)',
                [diff, stage, q, JSON.stringify(opts), ans, stars]
            );
        }
    }
}

async function getSettingsMap() {
    const [rows] = await pool.query('SELECT setting_key, setting_value FROM settings');
    const map = {};
    rows.forEach(r => { map[r.setting_key] = r.setting_value; });
    return map;
}

async function generateUniqueCardNumber() {
    while (true) {
        const p1 = Math.floor(1000 + Math.random() * 9000);
        const p2 = Math.floor(1000 + Math.random() * 9000);
        const p3 = Math.floor(1000 + Math.random() * 9000);
        const num = `7777 ${p1} ${p2} ${p3}`;
        const [[exists]] = await pool.query('SELECT id FROM cards WHERE card_number = ?', [num]);
        if (!exists) return num;
    }
}

function verifyTelegramWebAppData(initData) {
    if (!initData || !process.env.BOT_TOKEN) return null;
    const urlParams = new URLSearchParams(initData);
    const hash = urlParams.get('hash');
    if (!hash) return null;
    urlParams.delete('hash');
    const dataCheckString = Array.from(urlParams.entries()).sort().map(([k, v]) => `${k}=${v}`).join('\n');
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(process.env.BOT_TOKEN).digest();
    const calculatedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    if (calculatedHash !== hash) return null;
    const userJson = urlParams.get('user');
    return { user: userJson ? JSON.parse(userJson) : null, startParam: urlParams.get('start_param') || '' };
}

async function checkMandatorySubscription(userId) {
    const cfg = await getSettingsMap();
    if (cfg.sub_required === '0') return { ok: true, missing: [] };
    const [channels] = await pool.query('SELECT * FROM mandatory_channels WHERE is_active = 1 ORDER BY id ASC');
    if (!channels.length) return { ok: true, missing: [] };
    const missing = [];
    for (const ch of channels) {
        const raw = String(ch.channel_username || '').trim();
        if (!raw) continue;
        const chatId = /^-?\d+$/.test(raw) ? raw : (raw.startsWith('@') ? raw : '@' + raw);
        const url = (ch.invite_link && ch.invite_link.trim())
            ? ch.invite_link.trim()
            : (raw.startsWith('@') ? `https://t.me/${raw.slice(1)}` : (/^-?\d+$/.test(raw) ? 'https://t.me/' : `https://t.me/${raw}`));
        try {
            const member = await bot.telegram.getChatMember(chatId, Number(userId));
            if (['left', 'kicked'].includes(member.status)) {
                missing.push({ ...ch, url });
            }
        } catch (e) {
            missing.push({ ...ch, url });
        }
    }
    return { ok: missing.length === 0, missing };
}

function checkUserBanStatus(user) {
    if (user.is_banned) return { banned: true, reason: 'Hisobingiz admin tomonidan bloklangan.' };
    if (user.ban_until && new Date(user.ban_until) > new Date()) {
        const diffMin = Math.ceil((new Date(user.ban_until) - new Date()) / 60000);
        return { banned: true, reason: `Vaqtinchalik blok: yana ${diffMin} daqiqa qoldi.` };
    }
    return { banned: false };
}

// ==================== WEB APP API ====================
app.post('/api/auth', async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const { initData, fallbackUser, refParam } = req.body;
        let tgUser = null, startParam = refParam || '';

        const verified = verifyTelegramWebAppData(initData);
        if (verified && verified.user) {
            tgUser = verified.user;
            if (verified.startParam) startParam = verified.startParam;
        } else if (fallbackUser) {
            tgUser = fallbackUser;
        }
        if (!tgUser || !tgUser.id) return res.status(401).json({ error: 'Autentifikatsiya xatosi' });

        const cfg = await getSettingsMap();
        const refBonus = parseInt(cfg.referral_bonus || '15', 10);

        await conn.beginTransaction();
        const [[existing]] = await conn.query('SELECT * FROM users WHERE telegram_id = ? FOR UPDATE', [tgUser.id]);

        const fullName = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ') || 'Foydalanuvchi';
        const username = tgUser.username ? `@${tgUser.username.replace(/^@/, '')}` : '';
        const photoUrl = tgUser.photo_url || '';

        if (!existing) {
            const parsedRef = parseInt(String(startParam).replace(/\D/g, ''), 10);
            let validRef = null;
            if (parsedRef && parsedRef !== Number(tgUser.id)) {
                const [[refU]] = await conn.query('SELECT telegram_id FROM users WHERE telegram_id = ?', [parsedRef]);
                if (refU) {
                    validRef = refU.telegram_id;
                    const [[refPrimaryCard]] = await conn.query('SELECT id FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC LIMIT 1', [validRef]);
                    if (refPrimaryCard) {
                        await conn.query('UPDATE cards SET balance = balance + ? WHERE id = ?', [refBonus, refPrimaryCard.id]);
                        await conn.query('UPDATE users SET referrals_count = referrals_count + 1 WHERE telegram_id = ?', [validRef]);
                    } else {
                        await conn.query('UPDATE users SET referrals_count = referrals_count + 1, stars = stars + ? WHERE telegram_id = ?', [refBonus, validRef]);
                    }
                }
            }
            await conn.query(
                `INSERT INTO users (telegram_id, full_name, username, photo_url, referred_by, last_seen)
                 VALUES (?, ?, ?, ?, ?, NOW())`,
                [tgUser.id, fullName, username, photoUrl, validRef]
            );
        } else {
            await conn.query(
                `UPDATE users SET full_name = ?, username = IF(? != '', ?, username), photo_url = IF(? != '', ?, photo_url), last_seen = NOW() WHERE telegram_id = ?`,
                [fullName, username, username, photoUrl, photoUrl, tgUser.id]
            );
        }
        await conn.commit();

        const [[user]] = await pool.query('SELECT * FROM users WHERE telegram_id = ?', [tgUser.id]);
        const banCheck = checkUserBanStatus(user);
        if (banCheck.banned) return res.status(403).json({ error: banCheck.reason });

        const subCheck = await checkMandatorySubscription(tgUser.id);
        const [questions] = await pool.query('SELECT * FROM questions ORDER BY difficulty, stage, id ASC');
        const [withdrawals] = await pool.query('SELECT * FROM withdrawals WHERE telegram_id = ? ORDER BY id DESC', [tgUser.id]);
        const [referrals] = await pool.query('SELECT full_name, created_at FROM users WHERE referred_by = ? ORDER BY created_at DESC LIMIT 30', [tgUser.id]);
        const [cards] = await pool.query('SELECT * FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC', [tgUser.id]);
        const [transfers] = await pool.query('SELECT * FROM transfers WHERE sender_id = ? OR receiver_id = ? ORDER BY id DESC LIMIT 25', [tgUser.id, tgUser.id]);

        const envAdminId = String(process.env.ADMIN_TELEGRAM_ID || cfg.admin_telegram_id || '').trim();
        const isAdmin = Boolean(envAdminId && String(tgUser.id) === envAdminId);
        res.json({
            isAdmin,
            user,
            cards,
            subRequired: !subCheck.ok,
            missingChannels: subCheck.missing,
            questions: questions.map(q => ({
                id: q.id,
                difficulty: q.difficulty,
                stage: q.stage,
                q: q.question_text,
                options: typeof q.options_json === 'string' ? JSON.parse(q.options_json) : q.options_json,
                answer: q.correct_index,
                stars: q.stars_reward
            })),
            withdrawals,
            referrals,
            transfers,
            config: {
                minWithdraw: parseInt(cfg.min_withdraw || '50', 10),
                minReferrals: parseInt(cfg.min_referrals || '5', 10),
                referralBonus: refBonus,
                botUsername: cfg.bot_username || '',
                ownTransferFee: parseFloat(cfg.own_transfer_fee || '0'),
                p2pTransferFee: parseFloat(cfg.p2p_transfer_fee || '5')
            }
        });
    } catch (err) {
        await conn.rollback();
        console.error(err);
        res.status(500).json({ error: 'Server xatosi' });
    } finally {
        conn.release();
    }
});

app.post('/api/ping', async (req, res) => {
    if (req.body.telegram_id) {
        await pool.query('UPDATE users SET last_seen = NOW() WHERE telegram_id = ?', [req.body.telegram_id]).catch(() => {});
    }
    res.json({ ok: true });
});

app.post('/api/earn-star', async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const { telegram_id, question_id } = req.body;
        const [[q]] = await conn.query('SELECT stars_reward FROM questions WHERE id = ?', [question_id]);
        if (!q) { conn.release(); return res.status(404).json({ error: 'Savol topilmadi' }); }
        const reward = Math.min(30, Math.max(7, Number(q.stars_reward)));

        await conn.beginTransaction();
        const [[primaryCard]] = await conn.query(
            'SELECT id FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC LIMIT 1 FOR UPDATE',
            [telegram_id]
        );

        let target = 'account';
        if (primaryCard) {
            await conn.query('UPDATE cards SET balance = balance + ? WHERE id = ?', [reward, primaryCard.id]);
            await conn.query('UPDATE users SET last_seen = NOW() WHERE telegram_id = ?', [telegram_id]);
            target = 'card';
        } else {
            await conn.query('UPDATE users SET stars = stars + ?, last_seen = NOW() WHERE telegram_id = ?', [reward, telegram_id]);
        }
        await conn.commit();

        const [[user]] = await pool.query('SELECT stars FROM users WHERE telegram_id = ?', [telegram_id]);
        const [cards] = await pool.query('SELECT * FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC', [telegram_id]);
        res.json({ stars: user.stars, cards, added: reward, target });
    } catch (e) {
        await conn.rollback();
        res.status(500).json({ error: 'Xatolik' });
    } finally {
        conn.release();
    }
});

app.post('/api/finish-test', async (req, res) => {
    try {
        const { telegram_id, iq_score } = req.body;
        await pool.query('UPDATE users SET tests_count = tests_count + 1, best_iq = GREATEST(best_iq, ?), last_seen = NOW() WHERE telegram_id = ?', [iq_score, telegram_id]);
        const [[user]] = await pool.query('SELECT * FROM users WHERE telegram_id = ?', [telegram_id]);
        res.json({ user });
    } catch (e) {
        res.status(500).json({ error: 'Xatolik' });
    }
});

// ==================== IQ PAY KARTA & TRANZAKSIYA API ====================
app.post('/api/cards/create', async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const { telegram_id, card_name, card_theme, is_admin_mode, admin_password } = req.body;
        const cfg = await getSettingsMap();
        const isAdmin = is_admin_mode && cfg.admin_pass === admin_password;

        await conn.beginTransaction();
        const [[user]] = await conn.query('SELECT * FROM users WHERE telegram_id = ? FOR UPDATE', [telegram_id]);
        const [existingCards] = await conn.query('SELECT id FROM cards WHERE telegram_id = ? FOR UPDATE', [telegram_id]);

        if (!isAdmin && existingCards.length >= 3) {
            await conn.rollback();
            return res.status(400).json({ error: 'Maksimal 3 ta IQ Pay karta ochish mumkin!' });
        }

        const isFirstCard = existingCards.length === 0;
        const initialBalance = (!isAdmin && isFirstCard && user.stars > 0) ? user.stars : 0;

        if (initialBalance > 0) {
            await conn.query('UPDATE users SET stars = 0 WHERE telegram_id = ?', [telegram_id]);
        }

        const cardNumber = await generateUniqueCardNumber();
        await conn.query(
            'INSERT INTO cards (telegram_id, card_number, card_name, card_theme, balance, is_admin_card, is_primary) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [telegram_id, cardNumber, (card_name || 'IQ Pay Card').slice(0, 40), card_theme || 'ocean', initialBalance, isAdmin ? 1 : 0, isFirstCard ? 1 : 0]
        );
        await conn.commit();

        const [[updatedUser]] = await pool.query('SELECT * FROM users WHERE telegram_id = ?', [telegram_id]);
        const [cards] = await pool.query('SELECT * FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC', [telegram_id]);
        res.json({ user: updatedUser, cards, transferredFromAccount: initialBalance });
    } catch (e) {
        await conn.rollback();
        res.status(500).json({ error: 'Karta ochishda xatolik' });
    } finally {
        conn.release();
    }
});

app.post('/api/cards/set-primary', async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const { telegram_id, card_id } = req.body;
        await conn.beginTransaction();
        await conn.query('UPDATE cards SET is_primary = 0 WHERE telegram_id = ?', [telegram_id]);
        await conn.query('UPDATE cards SET is_primary = 1 WHERE id = ? AND telegram_id = ?', [card_id, telegram_id]);
        await conn.commit();
        const [cards] = await pool.query('SELECT * FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC', [telegram_id]);
        res.json({ cards });
    } catch (e) {
        await conn.rollback();
        res.status(500).json({ error: 'Xatolik' });
    } finally {
        conn.release();
    }
});

app.post('/api/cards/lookup', async (req, res) => {
    try {
        const { query, sender_id } = req.body;
        const clean = String(query || '').trim();
        const digitsOnly = clean.replace(/\s+/g, '');
        if (clean.length < 3) return res.json({ found: false });

        let cardRow = null;
        if (/^\d{16}$/.test(digitsOnly)) {
            const formatted = `${digitsOnly.slice(0, 4)} ${digitsOnly.slice(4, 8)} ${digitsOnly.slice(8, 12)} ${digitsOnly.slice(12, 16)}`;
            const [[c]] = await pool.query(
                `SELECT c.*, u.full_name, u.username FROM cards c JOIN users u ON c.telegram_id = u.telegram_id WHERE c.card_number = ?`,
                [formatted]
            );
            cardRow = c;
        } else {
            const userQuery = clean.startsWith('@') ? clean : '@' + clean;
            const [[c]] = await pool.query(
                `SELECT c.*, u.full_name, u.username FROM cards c JOIN users u ON c.telegram_id = u.telegram_id
                 WHERE u.username = ? OR u.telegram_id = ? ORDER BY c.is_primary DESC, c.id ASC LIMIT 1`,
                [userQuery, clean]
            );
            cardRow = c;
        }

        if (!cardRow) return res.json({ found: false });

        const cfg = await getSettingsMap();
        const isOwn = Number(cardRow.telegram_id) === Number(sender_id);
        const feePercent = isOwn ? parseFloat(cfg.own_transfer_fee || '0') : parseFloat(cfg.p2p_transfer_fee || '5');

        res.json({
            found: true,
            card: {
                id: cardRow.id,
                card_number: cardRow.card_number,
                card_name: cardRow.card_name,
                owner_name: cardRow.full_name,
                owner_username: cardRow.username,
                is_own: isOwn,
                fee_percent: feePercent
            }
        });
    } catch (e) {
        res.status(500).json({ found: false });
    }
});

app.post('/api/cards/transfer', async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const { sender_id, from_card_id, to_card_number, amount } = req.body;
        const sendAmount = parseInt(amount, 10);
        if (!sendAmount || sendAmount < 1) return res.status(400).json({ error: 'Miqdorni kiriting!' });

        const cfg = await getSettingsMap();
        await conn.beginTransaction();

        const [[fromCard]] = await conn.query('SELECT * FROM cards WHERE id = ? AND telegram_id = ? FOR UPDATE', [from_card_id, sender_id]);
        const [[toCard]] = await conn.query(
            `SELECT c.*, u.full_name FROM cards c JOIN users u ON c.telegram_id = u.telegram_id WHERE c.card_number = ? FOR UPDATE`,
            [to_card_number]
        );

        if (!fromCard || !toCard) { await conn.rollback(); return res.status(404).json({ error: 'Karta topilmadi!' }); }
        if (fromCard.id === toCard.id) { await conn.rollback(); return res.status(400).json({ error: 'Bir xil kartaga o‘tkazib bo‘lmaydi!' }); }

        const isOwn = Number(fromCard.telegram_id) === Number(toCard.telegram_id);
        const feePercent = isOwn ? parseFloat(cfg.own_transfer_fee || '0') : parseFloat(cfg.p2p_transfer_fee || '5');
        const feeAmount = Math.ceil((sendAmount * feePercent) / 100);
        const totalDebit = sendAmount + feeAmount;

        if (fromCard.balance < totalDebit) {
            await conn.rollback();
            return res.status(400).json({ error: `Kartada mablag‘ yetarli emas! (Jami komissiya bilan: ${totalDebit} ⭐)` });
        }

        await conn.query('UPDATE cards SET balance = balance - ? WHERE id = ?', [totalDebit, fromCard.id]);
        await conn.query('UPDATE cards SET balance = balance + ? WHERE id = ?', [sendAmount, toCard.id]);

        if (feeAmount > 0) {
            const [[adminCard]] = await conn.query(
                'SELECT id FROM cards WHERE is_admin_card = 1 OR telegram_id = ? ORDER BY is_admin_card DESC, is_primary DESC, id ASC LIMIT 1 FOR UPDATE',
                [cfg.admin_telegram_id || 0]
            );
            if (adminCard && adminCard.id !== fromCard.id) {
                await conn.query('UPDATE cards SET balance = balance + ? WHERE id = ?', [feeAmount, adminCard.id]);
            }
        }

        await conn.query(
            `INSERT INTO transfers (sender_id, sender_card, receiver_id, receiver_card, receiver_name, amount, fee_amount, transfer_type)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [sender_id, fromCard.card_number, toCard.telegram_id, toCard.card_number, toCard.full_name, sendAmount, feeAmount, isOwn ? 'own' : 'p2p']
        );

        await conn.commit();

        if (!isOwn) {
            bot.telegram.sendMessage(
                toCard.telegram_id,
                `💳 <b>IQ Pay — Kartangizga o‘tkazma keldi!</b>\n\n📥 <b>Karta:</b> <code>${toCard.card_number}</code>\n💰 <b>Miqdor:</b> <b>+${sendAmount} ⭐</b>`,
                { parse_mode: 'HTML' }
            ).catch(() => {});
        }

        const [cards] = await pool.query('SELECT * FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC', [sender_id]);
        const [transfers] = await pool.query('SELECT * FROM transfers WHERE sender_id = ? OR receiver_id = ? ORDER BY id DESC LIMIT 25', [sender_id, sender_id]);
        res.json({ cards, transfers, feeAmount, totalDebit });
    } catch (e) {
        await conn.rollback();
        res.status(500).json({ error: 'Tranzaksiya xatosi' });
    } finally {
        conn.release();
    }
});

app.post('/api/withdraw', async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const { telegram_id, target_username, amount } = req.body;
        const reqAmount = parseInt(amount, 10);
        const cfg = await getSettingsMap();
        const minWd = parseInt(cfg.min_withdraw || '50', 10);
        const minRefs = parseInt(cfg.min_referrals || '5', 10);

        await conn.beginTransaction();
        const [[user]] = await conn.query('SELECT * FROM users WHERE telegram_id = ? FOR UPDATE', [telegram_id]);
        const [[primaryCard]] = await conn.query(
            'SELECT * FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC LIMIT 1 FOR UPDATE',
            [telegram_id]
        );

        if (!primaryCard) {
            await conn.rollback();
            return res.status(400).json({ error: 'Avval Karta bo‘limida asosiy IQ Pay karta oching!' });
        }
        if (!user || user.referrals_count < minRefs) {
            await conn.rollback();
            return res.status(400).json({ error: `Kamida ${minRefs} ta referal kerak!` });
        }
        if (reqAmount < minWd || primaryCard.balance < reqAmount) {
            await conn.rollback();
            return res.status(400).json({ error: `Asosiy kartada mablag‘ yetarli emas! (Minimal: ${minWd} ⭐)` });
        }

        await conn.query('UPDATE cards SET balance = balance - ? WHERE id = ?', [reqAmount, primaryCard.id]);
        await conn.query('INSERT INTO withdrawals (telegram_id, full_name, target_username, amount) VALUES (?, ?, ?, ?)', [telegram_id, user.full_name, target_username, reqAmount]);
        try {
            const [[lastWd]] = await pool.query('SELECT * FROM withdrawals ORDER BY id DESC LIMIT 1');
            const cfg = await getSettingsMap().catch(() => ({}));
            const admId = process.env.ADMIN_TELEGRAM_ID || cfg.admin_telegram_id;
            if (lastWd && admId) {
                const msg = `💸 <b>YANGI STARS YECHISH SO‘ROVI #${lastWd.id}</b>\n\n👤 Foydalanuvchi: <b>${lastWd.full_name || 'User'}</b> (ID: <code>${lastWd.telegram_id}</code>)\n🎯 Manzil: <b>${lastWd.target_username}</b>\n⭐ Miqdor: <b>${lastWd.amount} Stars</b>`;
                await sendTgMsg(admId, msg, {
                    inline_keyboard: [[
                        { text: '✅ Tasdiqlash', callback_data: `wd_approve_${lastWd.id}` },
                        { text: '❌ Bekor qilish', callback_data: `wd_reject_${lastWd.id}` }
                    ]]
                });
            }
        } catch (e) { console.error('Admin wd notify err:', e.message); }
        await conn.commit();

        const [cards] = await pool.query('SELECT * FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC', [telegram_id]);
        const [withdrawals] = await pool.query('SELECT * FROM withdrawals WHERE telegram_id = ? ORDER BY id DESC', [telegram_id]);
        res.json({ cards, withdrawals });
    } catch (e) {
        await conn.rollback();
        res.status(500).json({ error: 'Xatolik' });
    } finally {
        conn.release();
    }
});

// ==================== ADMIN API ====================


async function getReal7DayChartStats() {
    const labels = [];
    const usersSeries = [];
    const volumeSeries = [];
    const feeSeries = [];
    const dayNames = ['Yak', 'Dush', 'Sesh', 'Chor', 'Pay', 'Jum', 'Shan'];

    for (let i = 6; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        const dateStr = `${yyyy}-${mm}-${dd}`;
        labels.push(dayNames[d.getDay()]);

        try {
            const [[uRow]] = await pool.query(
                "SELECT COUNT(*) AS cnt FROM users WHERE DATE(created_at) = ?",
                [dateStr]
            );
            usersSeries.push(Number((uRow && uRow.cnt) || 0));
        } catch (e) { usersSeries.push(0); }

        try {
            const [[tRow]] = await pool.query(
                "SELECT COALESCE(SUM(amount), 0) AS vol, COALESCE(SUM(fee), 0) AS fees FROM transfers WHERE DATE(created_at) = ?",
                [dateStr]
            );
            volumeSeries.push(Number((tRow && tRow.vol) || 0));
            feeSeries.push(Number((tRow && tRow.fees) || 0));
        } catch (e) {
            volumeSeries.push(0);
            feeSeries.push(0);
        }
    }
    return { labels, usersSeries, volumeSeries, feeSeries };
}

async function isAuthorizedAdmin(req) {
    const body = req.body || {};
    const pass = body.password;
    if (pass && (await checkAdmin(pass))) return true;
    const reqTgId = String(body.telegram_id || req.headers['x-telegram-id'] || '').trim();
    if (!reqTgId) return false;
    const cfg = await getSettingsMap().catch(() => ({}));
    const envAdminId = String(process.env.ADMIN_TELEGRAM_ID || cfg.admin_telegram_id || '').trim();
    return Boolean(envAdminId && reqTgId === envAdminId);
}

async function checkAdmin(pass) {
    const cfg = await getSettingsMap();
    return cfg.admin_pass === pass;
}

app.post('/api/admin/dashboard', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Parol noto‘g‘ri!' });
        const cfg = await getSettingsMap();

        const [[stats]] = await pool.query(`
            SELECT
                COUNT(*) AS total_users,
                COUNT(CASE WHEN last_seen >= NOW() - INTERVAL 2 MINUTE THEN 1 END) AS online_users,
                COALESCE(SUM(stars), 0) AS total_user_stars,
                COALESCE(SUM(tests_count), 0) AS total_tests,
                COALESCE(SUM(referrals_count), 0) AS total_referrals
            FROM users
        `);
        const [[wdStats]] = await pool.query(`SELECT COALESCE(SUM(CASE WHEN status = 'approved' THEN amount ELSE 0 END), 0) AS paid_stars FROM withdrawals`);
        const [[txStats]] = await pool.query(`SELECT COUNT(*) AS total_tx_count, COALESCE(SUM(amount), 0) AS total_tx_volume, COALESCE(SUM(fee_amount), 0) AS total_fee_earned FROM transfers`);

        const [dailyReport] = await pool.query(`SELECT DATE_FORMAT(created_at, '%d.%m') AS day_label, COUNT(*) AS new_users FROM users WHERE created_at >= CURDATE() - INTERVAL 6 DAY GROUP BY DATE(created_at), day_label ORDER BY DATE(created_at) ASC`);
        const [feeChartReport] = await pool.query(`SELECT DATE_FORMAT(created_at, '%d.%m') AS day_label, COALESCE(SUM(fee_amount), 0) AS fee_sum, COALESCE(SUM(amount), 0) AS volume_sum FROM transfers WHERE created_at >= CURDATE() - INTERVAL 6 DAY GROUP BY DATE(created_at), day_label ORDER BY DATE(created_at) ASC`);

        const [users] = await pool.query('SELECT * FROM users ORDER BY last_seen DESC LIMIT 150');
        const [questions] = await pool.query('SELECT * FROM questions ORDER BY difficulty, stage, id ASC');
        const [withdrawals] = await pool.query('SELECT * FROM withdrawals ORDER BY id DESC LIMIT 100');
        const [adminCards] = await pool.query('SELECT * FROM cards WHERE is_admin_card = 1 OR telegram_id = ? ORDER BY id DESC', [cfg.admin_telegram_id || 0]);

        res.json({ chartStats: await getReal7DayChartStats(), withdraws: (await pool.query("SELECT * FROM withdrawals ORDER BY id DESC LIMIT 100"))[0],
            stats: { ...stats, ...wdStats, ...txStats },
            dailyReport,
            feeChartReport,
            users,
            adminCards,
            questions: questions.map(q => ({
                id: q.id, difficulty: q.difficulty, stage: q.stage, q: q.question_text,
                options: typeof q.options_json === 'string' ? JSON.parse(q.options_json) : q.options_json,
                answer: q.correct_index, stars: q.stars_reward
            })),
            withdrawals,
            config: {
                minWithdraw: parseInt(cfg.min_withdraw || '50', 10),
                minReferrals: parseInt(cfg.min_referrals || '5', 10),
                referralBonus: parseInt(cfg.referral_bonus || '15', 10),
                botUsername: cfg.bot_username || '',
                proofChannel: cfg.proof_channel || '',
                subRequired: cfg.sub_required === '1',
                ownTransferFee: parseFloat(cfg.own_transfer_fee || '0'),
                p2pTransferFee: parseFloat(cfg.p2p_transfer_fee || '5'),
                adminTelegramId: cfg.admin_telegram_id || ''
            }
        });
    } catch (e) {
        res.status(500).json({ error: 'Dashboard xatosi' });
    }
});

app.post('/api/admin/user/action', async (req, res) => {
    if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
    const { telegram_id, action, amount, minutes } = req.body;
    if (action === 'add_stars') {
        const [[card]] = await pool.query('SELECT id FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC LIMIT 1', [telegram_id]);
        if (card) await pool.query('UPDATE cards SET balance = GREATEST(0, balance + ?) WHERE id = ?', [parseInt(amount, 10), card.id]);
        else await pool.query('UPDATE users SET stars = GREATEST(0, stars + ?) WHERE telegram_id = ?', [parseInt(amount, 10), telegram_id]);
    } else if (action === 'toggle_ban') {
        await pool.query('UPDATE users SET is_banned = 1 - is_banned, ban_until = NULL WHERE telegram_id = ?', [telegram_id]);
    } else if (action === 'timer_ban') {
        const mins = parseInt(minutes, 10);
        if (mins > 0) await pool.query('UPDATE users SET ban_until = DATE_ADD(NOW(), INTERVAL ? MINUTE) WHERE telegram_id = ?', [mins, telegram_id]);
        else await pool.query('UPDATE users SET ban_until = NULL WHERE telegram_id = ?', [telegram_id]);
    }
    res.json({ ok: true });
});

app.post('/api/admin/question', async (req, res) => {
    if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
    const { id, difficulty, stage, q, options, answer, stars } = req.body;
    const clampedStars = Math.min(30, Math.max(7, parseInt(stars, 10) || 10));
    const stg = Math.min(5, Math.max(1, parseInt(stage, 10) || 1));
    if (id) await pool.query('UPDATE questions SET difficulty=?, stage=?, question_text=?, options_json=?, correct_index=?, stars_reward=? WHERE id=?', [difficulty, stg, q, JSON.stringify(options), answer, clampedStars, id]);
    else await pool.query('INSERT INTO questions (difficulty, stage, question_text, options_json, correct_index, stars_reward) VALUES (?, ?, ?, ?, ?, ?)', [difficulty, stg, q, JSON.stringify(options), answer, clampedStars]);
    res.json({ ok: true });
});

app.post('/api/admin/question/delete', async (req, res) => {
    if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
    await pool.query('DELETE FROM questions WHERE id = ?', [req.body.id]);
    res.json({ ok: true });
});

app.post('/api/admin/withdraw/process', async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const { password, id, action } = req.body;
        if (!(await checkAdmin(password))) { conn.release(); return res.status(403).json({ error: 'Ruxsat yo‘q' }); }
        await conn.beginTransaction();
        const [[wd]] = await conn.query('SELECT * FROM withdrawals WHERE id = ? FOR UPDATE', [id]);
        if (!wd || wd.status !== 'pending') { await conn.rollback(); return res.status(400).json({ error: 'Allaqachon bajarilgan' }); }
        await conn.query('UPDATE withdrawals SET status = ? WHERE id = ?', [action, id]);
        if (action === 'rejected') {
            const [[card]] = await conn.query('SELECT id FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC LIMIT 1', [wd.telegram_id]);
            if (card) await conn.query('UPDATE cards SET balance = balance + ? WHERE id = ?', [wd.amount, card.id]);
            else await conn.query('UPDATE users SET stars = stars + ? WHERE telegram_id = ?', [wd.amount, wd.telegram_id]);
        }
        await conn.commit();

        const cfg = await getSettingsMap();
        if (action === 'approved') {
            bot.telegram.sendMessage(wd.telegram_id, `✅ <b>IQ Pay — To‘lov amalga oshirildi!</b>\n💰 Miqdor: <b>${wd.amount} ⭐</b>`, { parse_mode: 'HTML' }).catch(() => {});
            if (cfg.proof_channel) {
                const proofCh = cfg.proof_channel.startsWith('@') ? cfg.proof_channel : '@' + cfg.proof_channel;
                const proofText = `✅ <b>YANGI TO‘LOV AMALGA OSHIRILDI!</b>\n\n👤 <b>Foydalanuvchi:</b> ${wd.full_name}\n🆔 <b>ID:</b> <code>${wd.telegram_id}</code>\n📨 <b>Manzil:</b> ${wd.target_username}\n⭐ <b>Miqdor:</b> <b>${wd.amount} Stars</b>`;
                bot.telegram.sendMessage(proofCh, proofText, { parse_mode: 'HTML' }).catch(() => {});
            }
        }
        res.json({ ok: true });
    } catch (e) {
        await conn.rollback();
        res.status(500).json({ error: 'Xatolik' });
    } finally {
        conn.release();
    }
});

app.post('/api/admin/settings', async (req, res) => {
    if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
    const {
        minWithdraw, minReferrals, referralBonus, botUsername, proofChannel,
        subRequired, ownTransferFee, p2pTransferFee, adminTelegramId, newPassword,
        fakeOtvizEnabled, fakeOtvizInterval
    } = req.body;
    const intervalMin = Math.min(360, Math.max(1, parseInt(fakeOtvizInterval, 10) || 15));
    const pairs = [
        ['min_withdraw', String(Math.max(1, parseInt(minWithdraw, 10) || 50))],
        ['min_referrals', String(Math.max(0, parseInt(minReferrals, 10) || 0))],
        ['referral_bonus', String(Math.max(0, parseInt(referralBonus, 10) || 0))],
        ['bot_username', String(botUsername || '').replace(/^@/, '').trim()],
        ['proof_channel', String(proofChannel || '').trim()],
        ['sub_required', subRequired ? '1' : '0'],
        ['own_transfer_fee', String(Math.max(0, parseFloat(ownTransferFee) || 0))],
        ['p2p_transfer_fee', String(Math.max(0, parseFloat(p2pTransferFee) || 0))],
        ['admin_telegram_id', String(adminTelegramId || '').trim()],
        ['fake_otviz_enabled', fakeOtvizEnabled ? '1' : '0'],
        ['fake_otviz_interval', String(intervalMin)]
    ];
    if (newPassword && newPassword.trim()) pairs.push(['admin_pass', newPassword.trim()]);
    if (fakeOtvizEnabled) pairs.push(['last_fake_otviz_at', '0']);
    if (fakeOtvizEnabled) pairs.push(['last_fake_otviz_at', '0']);
    for (const [k, v] of pairs) {
        await pool.query('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', [k, v]);
    }
    res.json({ ok: true });
});

// Majburiy obuna kanallarini boshqarish
app.get('/api/admin/channels', async (req, res) => {
    const [rows] = await pool.query('SELECT * FROM mandatory_channels ORDER BY id ASC');
    res.json({ channels: rows });
});


app.post('/api/admin/channels/add', async (req, res) => {
    if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
    try {
        const rawCh = String(req.body.channel_username || req.body.username || '').trim();
        if (!rawCh) return res.status(400).json({ error: 'Kanal username yoki ID kiriting!' });
        const normCh = (rawCh.startsWith('-') || rawCh.startsWith('@')) ? rawCh.toLowerCase() : '@' + rawCh.toLowerCase();
        const [dupCh] = await pool.query(
            "SELECT id FROM mandatory_channels WHERE LOWER(TRIM(channel_username)) = ? OR LOWER(TRIM(channel_username)) = ? LIMIT 1",
            [normCh, normCh.replace(/^@/, '')]
        );
        if (dupCh.length > 0) {
            return res.status(400).json({ error: '⚠️ Bu kanal allaqachon ro‘yxatga qo‘shilgan!' });
        }
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        const title = String(req.body.title || 'Kanal').trim() || 'Kanal';
        const channel_username = String(req.body.channel_username || '').trim();
        const invite_link = String(req.body.invite_link || '').trim();
        if (!channel_username) return res.status(400).json({ error: 'Kanal @username yoki ID kiriting' });
        await pool.query(
            'INSERT INTO mandatory_channels (title, channel_username, invite_link, is_active) VALUES (?, ?, ?, 1)',
            [title, channel_username, invite_link]
        );
        await pool.query("INSERT INTO settings (setting_key, setting_value) VALUES ('sub_required', '1') ON DUPLICATE KEY UPDATE setting_value = '1'");
        const [channels] = await pool.query('SELECT * FROM mandatory_channels ORDER BY id ASC');
        res.json({ ok: true, channels });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/channels/edit', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        const { id, title, channel_username, invite_link } = req.body;
        await pool.query(
            'UPDATE mandatory_channels SET title = ?, channel_username = ?, invite_link = ? WHERE id = ?',
            [String(title || 'Kanal').trim(), String(channel_username || '').trim(), String(invite_link || '').trim(), id]
        );
        const [channels] = await pool.query('SELECT * FROM mandatory_channels ORDER BY id ASC');
        res.json({ ok: true, channels });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/channels/toggle', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        await pool.query('UPDATE mandatory_channels SET is_active = IF(is_active = 1, 0, 1) WHERE id = ?', [req.body.id]);
        const [channels] = await pool.query('SELECT * FROM mandatory_channels ORDER BY id ASC');
        res.json({ ok: true, channels });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/channels/delete', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        await pool.query('DELETE FROM mandatory_channels WHERE id = ?', [req.body.id]);
        const [channels] = await pool.query('SELECT * FROM mandatory_channels ORDER BY id ASC');
        res.json({ ok: true, channels });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/otviz/save', async (req, res) => {
    try {
        if (req.body.news_channel !== undefined) {
            await pool.query("INSERT INTO settings (setting_key, setting_value) VALUES ('news_channel', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [String(req.body.news_channel).trim()]);
        }
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        const proofChannel = String(req.body.proofChannel || '').trim();
        const enabled = req.body.fakeOtvizEnabled ? '1' : '0';
        const intervalMin = Math.min(360, Math.max(1, parseInt(req.body.fakeOtvizInterval, 10) || 15));
        const pairs = [
            ['proof_channel', proofChannel],
            ['fake_otviz_enabled', enabled],
            ['fake_otviz_interval', String(intervalMin)],
            ['last_fake_otviz_at', '0']
        ];
        for (const [k, v] of pairs) {
            await pool.query('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', [k, v]);
        }
        let testErr = null;
        if (enabled === '1' && proofChannel) {
            const firstSend = await sendOtvizPost({ isFake: true });
            if (firstSend.ok) {
                await pool.query("INSERT INTO settings (setting_key, setting_value) VALUES ('last_fake_otviz_at', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [String(Date.now())]);
            } else {
                testErr = firstSend.error;
            }
        }
        res.json({ ok: true, warning: testErr });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/channels/add_legacy', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        const title = String(req.body.title || 'Kanal').trim() || 'Kanal';
        const channel_username = String(req.body.channel_username || '').trim();
        const invite_link = String(req.body.invite_link || '').trim();
        if (!channel_username) return res.status(400).json({ error: 'Kanal @username yoki ID kiriting' });
        await pool.query(
            'INSERT INTO mandatory_channels (title, channel_username, invite_link) VALUES (?, ?, ?)',
            [title, channel_username, invite_link]
        );
        await pool.query("INSERT INTO settings (setting_key, setting_value) VALUES ('sub_required', '1') ON DUPLICATE KEY UPDATE setting_value = '1'");
        const [channels] = await pool.query('SELECT * FROM mandatory_channels ORDER BY id ASC');
        res.json({ ok: true, channels });
    } catch (e) {
        console.error("Kanal qo‘shish xatosi:", e);
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/channels/delete', async (req, res) => {
    if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
    await pool.query('DELETE FROM mandatory_channels WHERE id = ?', [req.body.id]);
    const [channels] = await pool.query('SELECT * FROM mandatory_channels ORDER BY id ASC');
    res.json({ ok: true, channels });
});

app.post('/api/admin/otviz/test', async (req, res) => {
    if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
    const sent = await sendOtvizPost({ isFake: true });
    if (!sent.ok) return res.status(400).json({ error: sent.error });
    res.json({ ok: true });
});


// ==================== PROMO KOD, KANALLAR VA OTVIZ TAYMER API ====================
app.post('/api/promo/redeem', async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const telegram_id = Number(req.body.telegram_id);
        const code = String(req.body.code || '').trim().toUpperCase();
        if (!telegram_id || !code) { conn.release(); return res.status(400).json({ error: 'Promo kodni kiriting' }); }

        await conn.beginTransaction();
        const [[promo]] = await conn.query('SELECT * FROM promo_codes WHERE UPPER(code) = ? FOR UPDATE', [code]);
        if (!promo) { await conn.rollback(); conn.release(); return res.status(404).json({ error: 'Bunday promo kod topilmadi' }); }
        if (Number(promo.is_active) === 0) { await conn.rollback(); conn.release(); return res.status(400).json({ error: 'Bu promo kod vaqtincha to‘xtatilgan' }); }
        if (promo.expires_at && new Date(promo.expires_at) <= new Date()) { await conn.rollback(); conn.release(); return res.status(400).json({ error: 'Promo kod muddati tugagan' }); }
        if (promo.used_count >= promo.max_uses) { await conn.rollback(); conn.release(); return res.status(400).json({ error: 'Promo kod limiti tugagan' }); }

        const [[already]] = await conn.query('SELECT id FROM promo_uses WHERE promo_id = ? AND telegram_id = ?', [promo.id, telegram_id]);
        if (already) { await conn.rollback(); conn.release(); return res.status(400).json({ error: 'Siz bu promo koddan allaqachon foydalangansiz' }); }

        await conn.query('INSERT INTO promo_uses (promo_id, telegram_id) VALUES (?, ?)', [promo.id, telegram_id]);
        await conn.query('UPDATE promo_codes SET used_count = used_count + 1 WHERE id = ?', [promo.id]);

        const [[primaryCard]] = await conn.query('SELECT id FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC LIMIT 1 FOR UPDATE', [telegram_id]);
        if (primaryCard) {
            await conn.query('UPDATE cards SET balance = balance + ? WHERE id = ?', [promo.reward, primaryCard.id]);
        } else {
            await conn.query('UPDATE users SET stars = stars + ? WHERE telegram_id = ?', [promo.reward, telegram_id]);
        }

        await conn.commit();
        const [[user]] = await pool.query('SELECT * FROM users WHERE telegram_id = ?', [telegram_id]);
        const [cards] = await pool.query('SELECT * FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC', [telegram_id]);
        conn.release();
        res.json({ ok: true, reward: promo.reward, user, cards });
    } catch (e) {
        await conn.rollback().catch(() => {});
        conn.release();
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/promos/list', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        const [promos] = await pool.query('SELECT * FROM promo_codes ORDER BY id DESC');
        res.json({ ok: true, promos });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/promos/add', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        const code = String(req.body.code || '').trim().toUpperCase();
        const reward = Math.max(1, parseInt(req.body.reward, 10) || 10);
        const maxUses = Math.max(1, parseInt(req.body.maxUses, 10) || 50);
        const durationMin = parseInt(req.body.durationMin, 10) || 0;
        if (!code) return res.status(400).json({ error: 'Promo kod matnini kiriting' });

        const expiresAt = durationMin > 0 ? new Date(Date.now() + durationMin * 60 * 1000) : null;
        await pool.query(
            'INSERT INTO promo_codes (code, reward, max_uses, expires_at, is_active) VALUES (?, ?, ?, ?, 1)',
            [code, reward, maxUses, expiresAt]
        );
        const [promos] = await pool.query('SELECT * FROM promo_codes ORDER BY id DESC');
        res.json({ ok: true, promos });
    } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') return res.status(400).json({ error: 'Bu promo kod allaqachon mavjud' });
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/promos/toggle', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        await pool.query('UPDATE promo_codes SET is_active = IF(is_active = 1, 0, 1) WHERE id = ?', [req.body.id]);
        const [promos] = await pool.query('SELECT * FROM promo_codes ORDER BY id DESC');
        res.json({ ok: true, promos });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/promos/delete', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        await pool.query('DELETE FROM promo_codes WHERE id = ?', [req.body.id]);
        await pool.query('DELETE FROM promo_uses WHERE promo_id = ?', [req.body.id]);
        const [promos] = await pool.query('SELECT * FROM promo_codes ORDER BY id DESC');
        res.json({ ok: true, promos });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/channels/add', async (req, res) => {
    if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
    try {
        const rawCh = String(req.body.channel_username || req.body.username || '').trim();
        if (!rawCh) return res.status(400).json({ error: 'Kanal username yoki ID kiriting!' });
        const normCh = (rawCh.startsWith('-') || rawCh.startsWith('@')) ? rawCh.toLowerCase() : '@' + rawCh.toLowerCase();
        const [dupCh] = await pool.query(
            "SELECT id FROM mandatory_channels WHERE LOWER(TRIM(channel_username)) = ? OR LOWER(TRIM(channel_username)) = ? LIMIT 1",
            [normCh, normCh.replace(/^@/, '')]
        );
        if (dupCh.length > 0) {
            return res.status(400).json({ error: '⚠️ Bu kanal allaqachon ro‘yxatga qo‘shilgan!' });
        }
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        const title = String(req.body.title || 'Kanal').trim() || 'Kanal';
        const channel_username = String(req.body.channel_username || '').trim();
        const invite_link = String(req.body.invite_link || '').trim();
        if (!channel_username) return res.status(400).json({ error: 'Kanal @username yoki ID kiriting' });
        await pool.query(
            'INSERT INTO mandatory_channels (title, channel_username, invite_link, is_active) VALUES (?, ?, ?, 1)',
            [title, channel_username, invite_link]
        );
        await pool.query("INSERT INTO settings (setting_key, setting_value) VALUES ('sub_required', '1') ON DUPLICATE KEY UPDATE setting_value = '1'");
        const [channels] = await pool.query('SELECT * FROM mandatory_channels ORDER BY id ASC');
        res.json({ ok: true, channels });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/channels/edit', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        const { id, title, channel_username, invite_link } = req.body;
        await pool.query(
            'UPDATE mandatory_channels SET title = ?, channel_username = ?, invite_link = ? WHERE id = ?',
            [String(title || 'Kanal').trim() || 'Kanal', String(channel_username || '').trim(), String(invite_link || '').trim(), id]
        );
        const [channels] = await pool.query('SELECT * FROM mandatory_channels ORDER BY id ASC');
        res.json({ ok: true, channels });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/channels/toggle', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        await pool.query('UPDATE mandatory_channels SET is_active = IF(is_active = 1, 0, 1) WHERE id = ?', [req.body.id]);
        const [channels] = await pool.query('SELECT * FROM mandatory_channels ORDER BY id ASC');
        res.json({ ok: true, channels });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/channels/delete', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        await pool.query('DELETE FROM mandatory_channels WHERE id = ?', [req.body.id]);
        const [channels] = await pool.query('SELECT * FROM mandatory_channels ORDER BY id ASC');
        res.json({ ok: true, channels });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/otviz/save', async (req, res) => {
    try {
        if (req.body.news_channel !== undefined) {
            await pool.query("INSERT INTO settings (setting_key, setting_value) VALUES ('news_channel', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [String(req.body.news_channel).trim()]);
        }
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        const proofChannel = String(req.body.proofChannel || '').trim();
        const enabled = req.body.fakeOtvizEnabled ? '1' : '0';
        const intervalMin = Math.min(360, Math.max(1, parseInt(req.body.fakeOtvizInterval, 10) || 15));
        const pairs = [
            ['proof_channel', proofChannel],
            ['fake_otviz_enabled', enabled],
            ['fake_otviz_interval', String(intervalMin)],
            ['last_fake_otviz_at', '0']
        ];
        for (const [k, v] of pairs) {
            await pool.query('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', [k, v]);
        }
        let testErr = null;
        if (enabled === '1' && proofChannel) {
            const firstSend = await sendOtvizPost({ isFake: true });
            if (firstSend.ok) {
                await pool.query("INSERT INTO settings (setting_key, setting_value) VALUES ('last_fake_otviz_at', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [String(Date.now())]);
            } else {
                testErr = firstSend.error;
            }
        }
        res.json({ ok: true, warning: testErr });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/otviz/test', async (req, res) => {
    try {
        if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
        const sent = await sendOtvizPost({ isFake: true });
        if (!sent.ok) return res.status(400).json({ error: sent.error });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ==================== OTVIZ (ISBOT) KANALI VA TAYMER ====================
const FAKE_NAMES = [
    "Jasurbek Karimov", "Madina Aliyeva", "Sardor Tursunov", "Nilufar Rahmonova",
    "Azizbek Qodirov", "Sevara Ismoilova", "Bekzod Xolmatov", "Dilnoza Usmonova",
    "Shohruh Mirzayev", "Zarina Yusupova", "Javohir Abdullayev", "Mohira Soliyeva",
    "Dostonbek Normatov", "Guli Ergasheva", "Ulug‘bek Saidov", "Kamola Hamidova",
    "Otabek Toshmatov", "Shahzoda Rustamova", "Boburjon Alimov", "Rayhona Sodiqova",
    "Sanjar Rasulov", "Munisa Sharipova", "Temur Xasanov", "Nargiza Jo‘rayeva"
];
const FAKE_AMOUNTS = [50, 65, 75, 80, 100, 120, 150, 175, 200, 250, 300, 350, 400, 450];

async function sendOtvizPost({ isFake = true, fullName = "", telegramId = "", amount = 0 } = {}) {
    try {
        const cfg = await getSettingsMap();
        const ch = String(cfg.proof_channel || "").trim();
        if (!ch) return { ok: false, error: "Otviz kanali kiritilmagan" };

        const chatId = /^-?\d+$/.test(ch) ? ch : (ch.startsWith("@") ? ch : "@" + ch);
        const botUser = (cfg.bot_username || (bot.botInfo && bot.botInfo.username) || "").replace(/^@/, "");
        const appLink = botUser ? `https://t.me/${botUser}?startapp=otviz` : getWebAppUrl();

        const userName = isFake
            ? FAKE_NAMES[Math.floor(Math.random() * FAKE_NAMES.length)]
            : (fullName || "Foydalanuvchi");
        const starsVal = isFake
            ? FAKE_AMOUNTS[Math.floor(Math.random() * FAKE_AMOUNTS.length)]
            : amount;
        const rawId = isFake
            ? String(Math.floor(100000000 + Math.random() * 899999999))
            : String(telegramId);
        const maskedId = rawId.length >= 6 ? `${rawId.slice(0, 3)}***${rawId.slice(-3)}` : rawId;

        const nowStr = new Date().toLocaleTimeString("uz-UZ", { timeZone: "Asia/Tashkent", hour: "2-digit", minute: "2-digit" });

        const text =
            `✅ <b>YANGI TO‘LOV AMALGA OSHIRILDI!</b>\n\n` +
            `👤 <b>Foydalanuvchi:</b> ${userName}\n` +
            `🆔 <b>ID:</b> <code>${maskedId}</code>\n` +
            `⭐ <b>Yechib olingan summa:</b> <b>${starsVal} Stars</b>\n` +
            `🕒 <b>Vaqt:</b> ${nowStr}\n` +
            `📌 <b>Holat:</b> Muvaffaqiyatli to‘landi ✅`;

        await bot.telegram.sendMessage(chatId, text, {
            parse_mode: "HTML",
            reply_markup: {
                inline_keyboard: [
                    [makeBtn("Botga o‘tish", appLink, { url: appLink, emojiId: "5368324170671202286", style: "primary" })]
                ]
            }
        });
        return { ok: true };
    } catch (e) {
        console.error("Otviz yuborish xatosi:", e.message);
        return { ok: false, error: e.message };
    }
}

let isOtvizRunning = false;
setInterval(async () => {
    if (isOtvizRunning) return;
    isOtvizRunning = true;
    try {
        const cfg = await getSettingsMap();
        if (cfg.fake_otviz_enabled === "1" && cfg.proof_channel) {
            const intervalMin = Math.min(360, Math.max(1, parseInt(cfg.fake_otviz_interval || "15", 10)));
            const lastAt = parseInt(cfg.last_fake_otviz_at || "0", 10);
            const now = Date.now();
            if (!lastAt || (now - lastAt) >= intervalMin * 60 * 1000) {
                const res = await sendOtvizPost({ isFake: true });
                if (res.ok) {
                    await pool.query(
                        "INSERT INTO settings (setting_key, setting_value) VALUES ('last_fake_otviz_at', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)",
                        [String(now)]
                    );
                }
            }
        }
    } catch (e) {
        console.error("Otviz taymer xatosi:", e.message);
    } finally {
        isOtvizRunning = false;
    }
}, 5 * 1000);

// ==================== TELEGRAM BOT (100% INLINE KEYBOARD + MAJBURIY OBUNA) ====================
const EMOJI_IDS = {
    APP: "5368324170671202286",
    PROFILE: "5373012449597335010",
    CARDS: "5372981976804366741",
    REF: "5372926953978341366",
    TOP: "5409008750893734809",
    WITHDRAW: "5472164874886846699",
    RULES: "5334882760735598374",
    HOME: "5465226866321268133"
};

function makeBtn(text, dataOrUrl, opts = {}) {
    const btn = { text };
    if (opts.webApp) btn.web_app = { url: dataOrUrl };
    else if (opts.url) btn.url = dataOrUrl;
    else btn.callback_data = dataOrUrl;

    if (opts.emojiId && /^\d+$/.test(opts.emojiId)) btn.icon_custom_emoji_id = opts.emojiId;
    if (opts.style) btn.style = opts.style;
    return btn;
}

function getWebAppUrl() {
    const base = process.env.WEBAPP_URL || process.env.RENDER_EXTERNAL_URL || "https://iq-stars-app.onrender.com";
    return `${base.replace(/\/$/, "")}?v=35`;
}

function getSubscriptionKeyboard(missingChannels) {
    const rows = missingChannels.map((ch, idx) => [
        makeBtn(`➕ ${ch.title || `${idx + 1}-kanalga obuna bo‘lish`}`, ch.url, { url: ch.url, style: "primary" })
    ]);
    rows.push([makeBtn("✅ Obunani tekshirish", "check_sub", { style: "success" })]);
    return { reply_markup: { inline_keyboard: rows } };
}

async function ensureBotSubscribed(ctx, edit = false) {
    const sub = await checkMandatorySubscription(ctx.from.id);
    if (sub.ok) return true;
    const text =
        `📢 <b>Botdan foydalanish uchun quyidagi kanallarga obuna bo‘ling:</b>\n\n` +
        `<i>Barcha kanallarga a’zo bo‘lgach, pastdagi «✅ Obunani tekshirish» tugmasini bosing.</i>`;
    const kb = getSubscriptionKeyboard(sub.missing);
    if (edit) {
        await ctx.editMessageText(text, { parse_mode: "HTML", ...kb }).catch(async () => {
            await ctx.replyWithHTML(text, kb);
        });
    } else {
        await ctx.replyWithHTML(text, kb);
    }
    return false;
}

function getInlineMainMenu() {
    const webUrl = getWebAppUrl();
    return {
        reply_markup: {
            inline_keyboard: [
                [makeBtn("IQ Test & IQ Pay", webUrl, { webApp: true, emojiId: EMOJI_IDS.APP, style: "primary" })],
                [
                    makeBtn("Kabinet", "menu_profile", { emojiId: EMOJI_IDS.PROFILE }),
                    makeBtn("Kartalar", "menu_cards", { emojiId: EMOJI_IDS.CARDS }),
                    makeBtn("Referal", "menu_ref", { emojiId: EMOJI_IDS.REF })
                ],
                [
                    makeBtn("Top 10", "menu_top", { emojiId: EMOJI_IDS.TOP }),
                    makeBtn("Yechish", "menu_withdraw", { emojiId: EMOJI_IDS.WITHDRAW, style: "success" }),
                    makeBtn("Qoidalar", "menu_rules", { emojiId: EMOJI_IDS.RULES })
                ]
            ]
        }
    };
}

function getBackToMenuKeyboard() {
    const webUrl = getWebAppUrl();
    return {
        reply_markup: {
            inline_keyboard: [
                [makeBtn("Ilovani ochish", webUrl, { webApp: true, emojiId: EMOJI_IDS.APP, style: "primary" })],
                [makeBtn("Asosiy menyu", "menu_home", { emojiId: EMOJI_IDS.HOME })]
            ]
        }
    };
}

bot.start(async (ctx) => {
    const u = ctx.from;
    const payload = ctx.startPayload || "";
    const fullName = [u.first_name, u.last_name].filter(Boolean).join(" ") || "Foydalanuvchi";
    const username = u.username ? `@${u.username}` : "";
    const cfg = await getSettingsMap();
    const refBonus = parseInt(cfg.referral_bonus || "15", 10);

    const [[existing]] = await pool.query("SELECT telegram_id FROM users WHERE telegram_id = ?", [u.id]);
    if (!existing) {
        const refId = parseInt(payload.replace(/\D/g, ""), 10);
        let validRef = null;
        if (refId && refId !== u.id) {
            const [[refUser]] = await pool.query("SELECT telegram_id FROM users WHERE telegram_id = ?", [refId]);
            if (refUser) {
                validRef = refUser.telegram_id;
                await pool.query("UPDATE users SET referrals_count = referrals_count + 1, stars = stars + ? WHERE telegram_id = ?", [refBonus, validRef]);
            }
        }
        await pool.query("INSERT INTO users (telegram_id, full_name, username, referred_by, last_seen) VALUES (?, ?, ?, ?, NOW())", [u.id, fullName, username, validRef]);
    }

    const rmMsg = await ctx.reply(".", { reply_markup: { remove_keyboard: true } }).catch(() => null);
    if (rmMsg) await ctx.deleteMessage(rmMsg.message_id).catch(() => {});

    if (!(await ensureBotSubscribed(ctx, false))) return;

    const text = `<b>Assalomu alaykum, ${u.first_name}!</b>\n\n<b>IQ Stars</b> va <b>IQ Pay</b> rasmiy platformasiga xush kelibsiz!\n\n<i>Mantiqiy savollarga javob bering, Stars yig‘ing va IQ Pay kartangiz orqali boshqaring.</i>\n\nKerakli bo‘limni tanlang:`;
    await ctx.replyWithHTML(text, getInlineMainMenu());
});

bot.action("check_sub", async (ctx) => {
    const sub = await checkMandatorySubscription(ctx.from.id);
    if (!sub.ok) {
        await ctx.answerCbQuery("❌ Hali barcha kanallarga obuna bo‘lmadingiz!", { show_alert: true });
        return;
    }
    await ctx.answerCbQuery("✅ Obuna tasdiqlandi!");
    const text = `✅ <b>Obuna tasdiqlandi!</b>\n\n<b>IQ Stars & IQ Pay</b> bo‘limlaridan birini tanlang:`;
    await ctx.editMessageText(text, { parse_mode: "HTML", ...getInlineMainMenu() }).catch(() => {});
});

bot.action("menu_home", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!(await ensureBotSubscribed(ctx, true))) return;
    const text = `<b>Asosiy menyu</b>\n\n<b>IQ Stars & IQ Pay</b> bo‘limlaridan birini tanlang:`;
    await ctx.editMessageText(text, { parse_mode: "HTML", ...getInlineMainMenu() }).catch(() => {});
});

bot.action("menu_profile", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!(await ensureBotSubscribed(ctx, true))) return;
    const [[u]] = await pool.query("SELECT * FROM users WHERE telegram_id = ?", [ctx.from.id]);
    if (!u) return ctx.answerCbQuery("Avval /start bosing", { show_alert: true });
    const [cards] = await pool.query("SELECT COALESCE(SUM(balance), 0) AS card_sum, COUNT(*) AS cnt FROM cards WHERE telegram_id = ?", [ctx.from.id]);
    const text = `<b>Shaxsiy Kabinet</b>\n\n<b>ID:</b> <code>${u.telegram_id}</code>\n<b>Hisobdagi Stars:</b> <b>${u.stars} ⭐</b>\n<b>Kartalardagi jami:</b> <b>${cards[0].card_sum} ⭐</b> (${cards[0].cnt} ta karta)\n<b>Rekord IQ:</b> <b>${u.best_iq}</b>\n<b>Referallar:</b> <b>${u.referrals_count} ta</b>`;
    await ctx.editMessageText(text, { parse_mode: "HTML", ...getBackToMenuKeyboard() }).catch(() => {});
});

bot.action("menu_cards", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!(await ensureBotSubscribed(ctx, true))) return;
    const [cards] = await pool.query("SELECT * FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC", [ctx.from.id]);
    let text = "<b>Sizning IQ Pay Kartalaringiz</b>\n\n";
    if (!cards.length) {
        text += "Sizda hali ochilgan <b>IQ Pay</b> karta yo‘q.\n\nIlovani ochib, <b>IQ Pay</b> bo‘limida bepul karta yarating!";
    } else {
        cards.forEach((c, i) => {
            text += `${i + 1}. <b>${c.card_name}</b> ${c.is_primary ? "(Asosiy)" : ""}\n<code>${c.card_number}</code> — <b>${c.balance} ⭐</b>\n\n`;
        });
    }
    await ctx.editMessageText(text, { parse_mode: "HTML", ...getBackToMenuKeyboard() }).catch(() => {});
});

bot.action("menu_ref", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!(await ensureBotSubscribed(ctx, true))) return;
    const cfg = await getSettingsMap();
    const botUser = cfg.bot_username || ctx.botInfo.username;
    const bonus = cfg.referral_bonus || "15";
    const text = `<b>Referal Tizimi</b>\n\nHar bir taklif qilingan do‘stingiz uchun <b>+${bonus} ⭐</b> mukofot olasiz!\n\n<b>Shaxsiy havolangiz:</b>\n<code>https://t.me/${botUser}?start=ref_${ctx.from.id}</code>`;
    await ctx.editMessageText(text, { parse_mode: "HTML", ...getBackToMenuKeyboard() }).catch(() => {});
});

bot.action("menu_top", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!(await ensureBotSubscribed(ctx, true))) return;
    const [rows] = await pool.query("SELECT full_name, best_iq FROM users ORDER BY best_iq DESC, stars DESC LIMIT 10");
    let text = "<b>Top 10 IQ Egalari</b>\n\n";
    if (!rows.length) text += "Hozircha reyting bo‘sh.";
    rows.forEach((r, i) => {
        text += `${i + 1}. <b>${r.full_name}</b> — <b>${r.best_iq} IQ</b>\n`;
    });
    await ctx.editMessageText(text, { parse_mode: "HTML", ...getBackToMenuKeyboard() }).catch(() => {});
});

bot.action("menu_withdraw", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!(await ensureBotSubscribed(ctx, true))) return;
    const cfg = await getSettingsMap();
    const text = `<b>Stars Yechib Olish</b>\n\n<b>Minimal yechish:</b> ${cfg.min_withdraw || 50} ⭐\n<b>Minimal referal:</b> ${cfg.min_referrals || 5} ta\n\nYechish uchun ilovani ochib <b>Profil</b> bo‘limidan so‘rov yuboring:`;
    await ctx.editMessageText(text, { parse_mode: "HTML", ...getBackToMenuKeyboard() }).catch(() => {});
});

bot.action("menu_promo", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!(await ensureBotSubscribed(ctx, true))) return;
    const text = `🎟 <b>Promo Kodlar</b> ❄️\n\nMaxsus promo kodni kiritib bepul <b>Stars</b> oling!\n\n👇 Ilovani oching va <b>Profil → Promo kod</b> bo‘limida kodingizni faollashtiring:`;
    await ctx.editMessageText(text, { parse_mode: "HTML", ...getBackToMenuKeyboard() }).catch(() => {});
});

bot.action("menu_rules", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!(await ensureBotSubscribed(ctx, true))) return;
    const text = `<b>Loyiha Qoidalari</b>\n\n1. IQ testlardan o‘ting va har bir to‘g‘ri javob uchun <b>Stars</b> ishlang.\n2. <b>IQ Pay</b> karta ochib, do‘stlaringizga Stars o‘tkazing.\n3. Yig‘ilgan Starslarni Telegram hisobingizga yechib oling.`;
    await ctx.editMessageText(text, { parse_mode: "HTML", ...getBackToMenuKeyboard() }).catch(() => {});
});

bot.on("text", async (ctx) => {
    if (ctx.message.text.startsWith("/")) return;
    if (!(await ensureBotSubscribed(ctx, false))) return;
    await ctx.replyWithHTML("Kerakli bo‘limni quyidagi tugmalar orqali tanlang:", getInlineMainMenu());
});

const PORT = process.env.PORT || 3000;

app.post('/api/admin/withdraws/action', async (req, res) => {
    if (!(await isAuthorizedAdmin(req))) return res.status(403).json({ error: 'Ruxsat yo‘q' });
    const { id, action } = req.body;
    try {
        const [[wd]] = await pool.query('SELECT * FROM withdrawals WHERE id = ?', [id]);
        if (!wd) return res.status(404).json({ error: 'So‘rov topilmadi' });
        if (wd.status !== 'pending') return res.status(400).json({ error: 'Allaqachon ko‘rib chiqilgan' });

        if (action === 'approve') {
            await pool.query("UPDATE withdrawals SET status = 'approved' WHERE id = ?", [id]);
            await sendTgMsg(wd.telegram_id, `✅ <b>Tabriklaymiz!</b> #${wd.id} raqamli <b>${wd.amount} ⭐</b> yechish so‘rovingiz tasdiqlandi va <b>${wd.target_username}</b> manziliga yuborildi!`);
            await notifyNewsChannel(`🎉 <b>YANGI TO‘LOV TASDIQLANDI!</b>\n\n👤 Foydalanuvchi: <b>${wd.full_name || 'Foydalanuvchi'}</b>\n⭐ Miqdor: <b>${wd.amount} Stars</b>\n✅ Holat: <b>To‘lab berildi</b>`);
        } else {
            await pool.query("UPDATE withdrawals SET status = 'rejected' WHERE id = ?", [id]);
            const [cards] = await pool.query('SELECT id FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC LIMIT 1', [wd.telegram_id]);
            if (cards.length > 0) {
                await pool.query('UPDATE cards SET balance = balance + ? WHERE id = ?', [wd.amount, cards[0].id]);
            } else {
                await pool.query('UPDATE users SET stars = stars + ? WHERE telegram_id = ?', [wd.amount, wd.telegram_id]);
            }
            await sendTgMsg(wd.telegram_id, `❌ #${wd.id} raqamli <b>${wd.amount} ⭐</b> yechish so‘rovingiz bekor qilindi. Mablag‘ balansingizga qaytarildi.`);
        }
        const [list] = await pool.query('SELECT * FROM withdrawals ORDER BY id DESC LIMIT 100');
        res.json({ ok: true, withdraws: list });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/bot/webhook', async (req, res) => {
    res.sendStatus(200);

    const msg = req.body && req.body.message;
    if (msg && msg.text && msg.text.startsWith('/start')) {
        const webAppUrl = process.env.WEBAPP_URL || process.env.RENDER_EXTERNAL_URL || 'https://iq-stars-app.onrender.com';
        const firstName = (msg.from && msg.from.first_name) ? msg.from.first_name : 'Do‘stim';
        await sendTgMsg(
            msg.chat.id,
            `👋 <b>Salom, ${firstName}!</b>\n\n🧠 <b>IQ Stars & IQ Pay</b> rasmiy mini-ilovasiga xush kelibsiz!\n\n⭐ IQ testlarni yeching, do‘stlaringizni taklif qiling va to‘plagan Starslaringizni haqiqiy Telegram Stars ko‘rinishida yechib oling!`,
            {
                inline_keyboard: [[
                    { text: '🚀 IQ Stars Ilovasini Ochish', web_app: { url: webAppUrl } }
                ]]
            }
        );
        return;
    }

    const cb = req.body && req.body.callback_query;
    if (!cb || !cb.data) return;
    if (!cb.data.startsWith('wd_approve_') && !cb.data.startsWith('wd_reject_')) return;

    const isApprove = cb.data.startsWith('wd_approve_');
    const wdId = parseInt(cb.data.split('_')[2], 10);
    const cfg = await getSettingsMap().catch(() => ({}));
    const admId = String(process.env.ADMIN_TELEGRAM_ID || cfg.admin_telegram_id || '').trim();
    if (admId && String(cb.from.id) !== admId) {
        return answerCallback(cb.id, '❌ Faqat admin tasdiqlay oladi!');
    }

    try {
        const [[wd]] = await pool.query('SELECT * FROM withdrawals WHERE id = ?', [wdId]);
        if (!wd) return answerCallback(cb.id, 'So‘rov topilmadi');
        if (wd.status !== 'pending') return answerCallback(cb.id, 'Allaqachon ko‘rib chiqilgan!');

        if (isApprove) {
            await pool.query("UPDATE withdrawals SET status = 'approved' WHERE id = ?", [wdId]);
            await answerCallback(cb.id, '✅ Tasdiqlandi!');
            await editTgMsg(cb.message.chat.id, cb.message.message_id, `✅ <b>TASDIQLANDI (#${wd.id})</b>\n👤 ${wd.full_name} (${wd.target_username}) — <b>${wd.amount} ⭐</b>`);
            await sendTgMsg(wd.telegram_id, `✅ <b>#${wd.id}</b> raqamli <b>${wd.amount} ⭐</b> yechish so‘rovingiz tasdiqlandi!`);
            await notifyNewsChannel(`🎉 <b>YANGI TO‘LOV TASDIQLANDI!</b>\n\n👤 Foydalanuvchi: <b>${wd.full_name || 'Foydalanuvchi'}</b>\n⭐ Miqdor: <b>${wd.amount} Stars</b>\n✅ Holat: <b>To‘lab berildi</b>`);
        } else {
            await pool.query("UPDATE withdrawals SET status = 'rejected' WHERE id = ?", [wdId]);
            const [cards] = await pool.query('SELECT id FROM cards WHERE telegram_id = ? ORDER BY is_primary DESC, id ASC LIMIT 1', [wd.telegram_id]);
            if (cards.length > 0) {
                await pool.query('UPDATE cards SET balance = balance + ? WHERE id = ?', [wd.amount, cards[0].id]);
            } else {
                await pool.query('UPDATE users SET stars = stars + ? WHERE telegram_id = ?', [wd.amount, wd.telegram_id]);
            }
            await answerCallback(cb.id, '❌ Bekor qilindi va balans qaytarildi!');
            await editTgMsg(cb.message.chat.id, cb.message.message_id, `❌ <b>BEKOR QILINDI (#${wd.id})</b>\n👤 ${wd.full_name} (${wd.target_username}) — <b>${wd.amount} ⭐</b>`);
            await sendTgMsg(wd.telegram_id, `❌ <b>#${wd.id}</b> raqamli <b>${wd.amount} ⭐</b> yechish so‘rovingiz bekor qilindi va balansingizga qaytarildi.`);
        }
    } catch (e) { console.error('Callback err:', e.message); }
});

let lastUpdateOffset = 0;
setInterval(async () => {
    const token = process.env.BOT_TOKEN;
    if (!token) return;
    try {
        const r = await fetch(`https://api.telegram.org/bot${token}/getUpdates?offset=${lastUpdateOffset + 1}&timeout=1&allowed_updates=["message","callback_query"]`);
        const d = await r.json();
        if (!d.ok || !Array.isArray(d.result)) return;
        for (const upd of d.result) {
            lastUpdateOffset = Math.max(lastUpdateOffset, upd.update_id);
            if (upd.callback_query) {
                await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/bot/webhook`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(upd)
                }).catch(() => {});
            }
        }
    } catch (e) {}
}, 3000);

app.listen(PORT, '0.0.0.0', async () => {
    console.log(`🚀 Server ${PORT}-portda ishga tushdi`);
    try {
        await initDB();
        console.log('✅ MySQL bazasi ulandi va jadvallar tayyor!');
        bot.launch().then(() => console.log('🤖 Telegram bot ishga tushdi')).catch(e => console.error('Bot xatosi:', e.message));
    } catch (err) {
        console.error('❌ MySQL ulanish xatosi:', err.message);
    }
});
