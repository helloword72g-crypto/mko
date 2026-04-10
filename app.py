"""
BIGWIN Flask Backend — Railway + PostgreSQL
All game logic, auth, recharges, withdrawals, bets, admin
"""

import os, secrets, hashlib, json
from datetime import datetime, timezone
from functools import wraps
from flask import Flask, request, jsonify, send_from_directory, session
import psycopg2
from psycopg2.extras import RealDictCursor
from psycopg2 import pool

app = Flask(__name__, static_folder='static', template_folder='templates')
app.secret_key = os.environ.get('SECRET_KEY', secrets.token_hex(32))

# ─── DB CONNECTION POOL ────────────────────────────────────────
DATABASE_URL = os.environ.get('DATABASE_URL', '')

db_pool = None

def get_pool():
    global db_pool
    if db_pool is None:
        db_pool = pool.SimpleConnectionPool(1, 10, DATABASE_URL)
    return db_pool

def get_db():
    return get_pool().getconn()

def release_db(conn):
    get_pool().putconn(conn)

def query(sql, params=(), fetch='all'):
    conn = get_db()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(sql, params)
            if fetch == 'one':
                result = cur.fetchone()
            elif fetch == 'none':
                result = None
            else:
                result = cur.fetchall()
            conn.commit()
            return result
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        release_db(conn)

# ─── INIT DATABASE ─────────────────────────────────────────────
def init_db():
    conn = get_db()
    try:
        with conn.cursor() as cur:
            cur.execute("""
            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                username VARCHAR(20) UNIQUE NOT NULL,
                password_hash VARCHAR(128) NOT NULL,
                usercode VARCHAR(10) UNIQUE NOT NULL,
                balance NUMERIC(12,2) DEFAULT 0,
                total_bets INT DEFAULT 0,
                total_wins INT DEFAULT 0,
                total_losses INT DEFAULT 0,
                total_recharge NUMERIC(12,2) DEFAULT 0,
                total_withdraw NUMERIC(12,2) DEFAULT 0,
                referral_earnings NUMERIC(12,2) DEFAULT 0,
                team_count INT DEFAULT 0,
                win_streak INT DEFAULT 0,
                best_streak INT DEFAULT 0,
                refby VARCHAR(10) DEFAULT NULL,
                status VARCHAR(10) DEFAULT 'active',
                is_admin BOOLEAN DEFAULT FALSE,
                joined_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE TABLE IF NOT EXISTS bets (
                id BIGSERIAL PRIMARY KEY,
                username VARCHAR(20) NOT NULL,
                choice VARCHAR(20) NOT NULL,
                label VARCHAR(30) NOT NULL,
                color VARCHAR(10) NOT NULL,
                odds NUMERIC(5,2) NOT NULL,
                amount NUMERIC(10,2) NOT NULL,
                win_amt NUMERIC(10,2) DEFAULT 0,
                status VARCHAR(10) DEFAULT 'pending',
                period VARCHAR(20) NOT NULL,
                mode INT DEFAULT 1,
                created_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE TABLE IF NOT EXISTS recharges (
                id BIGSERIAL PRIMARY KEY,
                username VARCHAR(20) NOT NULL,
                amount NUMERIC(10,2) NOT NULL,
                utr VARCHAR(30) NOT NULL,
                status VARCHAR(10) DEFAULT 'Pending',
                refby VARCHAR(10) DEFAULT NULL,
                created_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE TABLE IF NOT EXISTS withdrawals (
                id BIGSERIAL PRIMARY KEY,
                username VARCHAR(20) NOT NULL,
                amount NUMERIC(10,2) NOT NULL,
                upi VARCHAR(50) NOT NULL,
                status VARCHAR(10) DEFAULT 'Pending',
                created_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE TABLE IF NOT EXISTS game_history (
                id BIGSERIAL PRIMARY KEY,
                period VARCHAR(20) NOT NULL,
                number INT NOT NULL,
                color VARCHAR(20) NOT NULL,
                big_small VARCHAR(10) NOT NULL,
                mode INT DEFAULT 1,
                created_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE TABLE IF NOT EXISTS settings (
                key VARCHAR(50) PRIMARY KEY,
                value TEXT NOT NULL
            );

            INSERT INTO settings (key, value) VALUES
                ('upi', 'bigwin@upi'),
                ('notice', 'Welcome to BigWin! Min Bet ₹10 • Green/Red=1.95x • Violet=4.5x • Numbers=9x'),
                ('min_recharge', '100'),
                ('min_withdraw', '200'),
                ('color_mult', '1.95'),
                ('num_mult', '9'),
                ('violet_mult', '4.5'),
                ('game_active', 'true'),
                ('maintenance', 'false'),
                ('ref_commission', '5')
            ON CONFLICT (key) DO NOTHING;
            """)
            conn.commit()

            # Create admin user if not exists
            admin_hash = hash_password('admin123')
            cur.execute("""
                INSERT INTO users (username, password_hash, usercode, is_admin, status, balance)
                VALUES ('admin', %s, 'ADMIN01', TRUE, 'active', 0)
                ON CONFLICT (username) DO NOTHING
            """, (admin_hash,))
            conn.commit()
    finally:
        release_db(conn)

# ─── HELPERS ──────────────────────────────────────────────────
def hash_password(pw):
    return hashlib.sha256(pw.encode()).hexdigest()

def rand_code():
    return secrets.token_hex(3).upper()

def get_setting(key, default=''):
    row = query("SELECT value FROM settings WHERE key=%s", (key,), fetch='one')
    return row['value'] if row else default

def get_all_settings():
    rows = query("SELECT key, value FROM settings")
    return {r['key']: r['value'] for r in rows}

def get_num_data(num):
    if num == 0:
        color, hex_col = 'Violet+Red', '#7c3aed'
    elif num == 5:
        color, hex_col = 'Violet+Green', '#7c3aed'
    elif num % 2 == 0:
        color, hex_col = 'Red', '#f0483e'
    else:
        color, hex_col = 'Green', '#06b96f'
    big_small = 'Big' if num >= 5 else 'Small'
    return {'num': num, 'color': color, 'hex': hex_col, 'bigSmall': big_small}

def login_required(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        if 'username' not in session:
            return jsonify({'error': 'Not logged in'}), 401
        return f(*args, **kwargs)
    return decorated

def admin_required(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        if 'username' not in session or not session.get('is_admin'):
            return jsonify({'error': 'Admin only'}), 403
        return f(*args, **kwargs)
    return decorated

# ─── SERVE FRONTEND ───────────────────────────────────────────
@app.route('/')
def index():
    return send_from_directory('templates', 'index.html')

@app.route('/admin')
def admin():
    return send_from_directory('templates', 'admin.html')

@app.route('/static/<path:filename>')
def static_files(filename):
    return send_from_directory('static', filename)

# ─── AUTH ROUTES ──────────────────────────────────────────────
@app.route('/api/register', methods=['POST'])
def register():
    data = request.json
    username = (data.get('username') or '').strip()
    password = (data.get('password') or '').strip()
    ref = (data.get('ref') or '').strip().upper()

    import re
    if not re.match(r'^[6-9]\d{9}$', username):
        return jsonify({'error': 'Invalid mobile number'}), 400
    if len(password) < 6:
        return jsonify({'error': 'Password too short'}), 400

    # maintenance check
    if get_setting('maintenance') == 'true':
        return jsonify({'error': 'Platform under maintenance'}), 503

    existing = query("SELECT id FROM users WHERE username=%s", (username,), fetch='one')
    if existing:
        return jsonify({'error': 'Mobile number already registered'}), 409

    code = rand_code()
    while query("SELECT id FROM users WHERE usercode=%s", (code,), fetch='one'):
        code = rand_code()

    pw_hash = hash_password(password)
    ref_valid = None
    if ref:
        refuser = query("SELECT username FROM users WHERE usercode=%s", (ref,), fetch='one')
        if refuser:
            ref_valid = ref

    query("""
        INSERT INTO users (username, password_hash, usercode, refby)
        VALUES (%s, %s, %s, %s)
    """, (username, pw_hash, code, ref_valid), fetch='none')

    if ref_valid:
        query("UPDATE users SET team_count = team_count+1 WHERE usercode=%s", (ref_valid,), fetch='none')

    user = query("SELECT * FROM users WHERE username=%s", (username,), fetch='one')
    session['username'] = username
    session['is_admin'] = False
    return jsonify({'ok': True, 'user': _safe_user(user)})

@app.route('/api/login', methods=['POST'])
def login():
    data = request.json
    username = (data.get('username') or '').strip()
    password = (data.get('password') or '').strip()

    if get_setting('maintenance') == 'true' and username != 'admin':
        return jsonify({'error': 'Platform under maintenance'}), 503

    user = query("SELECT * FROM users WHERE username=%s", (username,), fetch='one')
    if not user or user['password_hash'] != hash_password(password):
        return jsonify({'error': 'Incorrect number or password'}), 401
    if user['status'] == 'blocked':
        return jsonify({'error': 'Account blocked. Contact support.'}), 403

    session['username'] = username
    session['is_admin'] = user['is_admin']
    return jsonify({'ok': True, 'user': _safe_user(user)})

@app.route('/api/logout', methods=['POST'])
def logout():
    session.clear()
    return jsonify({'ok': True})

@app.route('/api/me')
@login_required
def me():
    user = query("SELECT * FROM users WHERE username=%s", (session['username'],), fetch='one')
    if not user:
        session.clear()
        return jsonify({'error': 'User not found'}), 404
    return jsonify({'user': _safe_user(user)})

def _safe_user(u):
    return {
        'username': u['username'],
        'usercode': u['usercode'],
        'balance': float(u['balance']),
        'total_bets': u['total_bets'],
        'total_wins': u['total_wins'],
        'total_losses': u['total_losses'],
        'total_recharge': float(u['total_recharge']),
        'total_withdraw': float(u['total_withdraw']),
        'referral_earnings': float(u['referral_earnings']),
        'team_count': u['team_count'],
        'win_streak': u['win_streak'],
        'best_streak': u['best_streak'],
        'refby': u['refby'],
        'status': u['status'],
        'is_admin': u['is_admin'],
        'joined_at': u['joined_at'].isoformat() if u['joined_at'] else '',
    }

# ─── SETTINGS ─────────────────────────────────────────────────
@app.route('/api/settings')
def settings():
    return jsonify(get_all_settings())

# ─── BETTING ──────────────────────────────────────────────────
@app.route('/api/bet', methods=['POST'])
@login_required
def place_bet():
    data = request.json
    username = session['username']
    choice   = data.get('choice', '')
    label    = data.get('label', '')
    color    = data.get('color', '')
    odds     = float(data.get('odds', 1.95))
    amount   = float(data.get('amount', 0))
    period   = data.get('period', '')
    mode     = int(data.get('mode', 1))

    if amount < 10:
        return jsonify({'error': 'Minimum bet is ₹10'}), 400

    # Atomic balance deduct
    result = query("""
        UPDATE users SET balance = balance - %s
        WHERE username = %s AND balance >= %s
        RETURNING balance
    """, (amount, username, amount), fetch='one')

    if not result:
        return jsonify({'error': 'Insufficient balance'}), 400

    query("""
        INSERT INTO bets (username, choice, label, color, odds, amount, period, mode)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
    """, (username, choice, label, color, odds, amount, period, mode), fetch='none')

    return jsonify({'ok': True, 'balance': float(result['balance'])})

@app.route('/api/bets')
@login_required
def my_bets():
    username = session['username']
    rows = query("""
        SELECT * FROM bets WHERE username=%s ORDER BY created_at DESC LIMIT 50
    """, (username,))
    return jsonify({'bets': [dict(r) for r in rows]})

# ─── GAME RESULT ──────────────────────────────────────────────
@app.route('/api/result', methods=['POST'])
@login_required
def post_result():
    """Called by frontend timer when round ends. Resolves pending bets."""
    data = request.json
    username = session['username']
    mode     = int(data.get('mode', 1))
    period   = data.get('period', '')

    # Get all pending bets for this user+period
    pending = query("""
        SELECT * FROM bets
        WHERE username=%s AND period=%s AND mode=%s AND status='pending'
    """, (username, period, mode))

    # Smart result engine — pick number with min payout exposure
    exposure = {i: 0.0 for i in range(10)}
    for bet in pending:
        amt  = float(bet['amount'])
        odds = float(bet['odds'])
        for i in range(10):
            rd = get_num_data(i)
            would_win = False
            if bet['choice'] == 'green'  and 'Green'  in rd['color']: would_win = True
            if bet['choice'] == 'red'    and 'Red'    in rd['color']: would_win = True
            if bet['choice'] == 'violet' and 'Violet' in rd['color']: would_win = True
            if bet['choice'] == str(i):                                would_win = True
            if would_win:
                exposure[i] += amt * odds

    if pending:
        import random
        sorted_exp = sorted(exposure.items(), key=lambda x: x[1])[:3]
        num = int(random.choice(sorted_exp)[0])
    else:
        import random
        num = random.randint(0, 9)

    rd = get_num_data(num)

    # Save to game history
    query("""
        INSERT INTO game_history (period, number, color, big_small, mode)
        VALUES (%s, %s, %s, %s, %s)
        ON CONFLICT DO NOTHING
    """, (period, num, rd['color'], rd['bigSmall'], mode), fetch='none')

    # Resolve bets
    total_win = 0.0
    for bet in pending:
        won = False
        if bet['choice'] == 'green'  and 'Green'  in rd['color']: won = True
        if bet['choice'] == 'red'    and 'Red'    in rd['color']: won = True
        if bet['choice'] == 'violet' and 'Violet' in rd['color']: won = True
        if bet['choice'] == str(num):                               won = True

        if won:
            win_amt = round(float(bet['amount']) * float(bet['odds']), 2)
            query("""
                UPDATE bets SET status='win', win_amt=%s WHERE id=%s
            """, (win_amt, bet['id']), fetch='none')
            query("""
                UPDATE users SET
                    balance = balance + %s,
                    total_wins = total_wins + 1,
                    total_bets = total_bets + 1,
                    win_streak = win_streak + 1,
                    best_streak = GREATEST(best_streak, win_streak + 1)
                WHERE username=%s
            """, (win_amt, username), fetch='none')
            total_win += win_amt
        else:
            query("UPDATE bets SET status='lose' WHERE id=%s", (bet['id'],), fetch='none')
            query("""
                UPDATE users SET
                    total_losses = total_losses + 1,
                    total_bets = total_bets + 1,
                    win_streak = 0
                WHERE username=%s
            """, (username,), fetch='none')

    user = query("SELECT * FROM users WHERE username=%s", (username,), fetch='one')
    return jsonify({
        'ok': True,
        'result': rd,
        'total_win': total_win,
        'had_bet': len(pending) > 0,
        'balance': float(user['balance']),
        'win_streak': user['win_streak'],
    })

@app.route('/api/history')
def game_history():
    mode = request.args.get('mode', 1, type=int)
    rows = query("""
        SELECT * FROM game_history WHERE mode=%s ORDER BY created_at DESC LIMIT 50
    """, (mode,))
    return jsonify({'history': [dict(r) for r in rows]})

# ─── RECHARGE ─────────────────────────────────────────────────
@app.route('/api/recharge', methods=['POST'])
@login_required
def submit_recharge():
    data     = request.json
    username = session['username']
    amount   = float(data.get('amount', 0))
    utr      = (data.get('utr') or '').strip()

    min_r = float(get_setting('min_recharge', '100'))
    if amount < min_r:
        return jsonify({'error': f'Minimum recharge is ₹{int(min_r)}'}), 400
    if not utr or len(utr) < 8:
        return jsonify({'error': 'Invalid UTR ID'}), 400

    dup = query("SELECT id FROM recharges WHERE utr=%s", (utr,), fetch='one')
    if dup:
        return jsonify({'error': 'UTR already submitted'}), 409

    user = query("SELECT refby FROM users WHERE username=%s", (username,), fetch='one')
    refby = user['refby'] if user else None

    query("""
        INSERT INTO recharges (username, amount, utr, refby)
        VALUES (%s, %s, %s, %s)
    """, (username, amount, utr, refby), fetch='none')

    return jsonify({'ok': True})

@app.route('/api/recharges')
@login_required
def my_recharges():
    username = session['username']
    rows = query("""
        SELECT * FROM recharges WHERE username=%s ORDER BY created_at DESC
    """, (username,))
    return jsonify({'recharges': [dict(r) for r in rows]})

# ─── WITHDRAW ─────────────────────────────────────────────────
@app.route('/api/withdraw', methods=['POST'])
@login_required
def submit_withdraw():
    data     = request.json
    username = session['username']
    amount   = float(data.get('amount', 0))
    upi      = (data.get('upi') or '').strip()

    min_w = float(get_setting('min_withdraw', '200'))
    if amount < min_w:
        return jsonify({'error': f'Minimum withdrawal is ₹{int(min_w)}'}), 400
    if '@' not in upi:
        return jsonify({'error': 'Invalid UPI ID'}), 400

    # Atomic deduct
    result = query("""
        UPDATE users SET balance = balance - %s
        WHERE username=%s AND balance >= %s
        RETURNING balance
    """, (amount, username, amount), fetch='one')
    if not result:
        return jsonify({'error': 'Insufficient balance'}), 400

    query("""
        INSERT INTO withdrawals (username, amount, upi)
        VALUES (%s, %s, %s)
    """, (username, amount, upi), fetch='none')

    return jsonify({'ok': True, 'balance': float(result['balance'])})

@app.route('/api/withdrawals')
@login_required
def my_withdrawals():
    username = session['username']
    rows = query("""
        SELECT * FROM withdrawals WHERE username=%s ORDER BY created_at DESC
    """, (username,))
    return jsonify({'withdrawals': [dict(r) for r in rows]})

# ─── AVIATOR — balance sync ────────────────────────────────────
@app.route('/api/aviator/bet', methods=['POST'])
@login_required
def aviator_bet():
    data = request.json
    username = session['username']
    amount = float(data.get('amount', 0))
    if amount < 1:
        return jsonify({'error': 'Minimum bet ₹1'}), 400
    result = query("""
        UPDATE users SET balance = balance - %s
        WHERE username=%s AND balance >= %s
        RETURNING balance
    """, (amount, username, amount), fetch='one')
    if not result:
        return jsonify({'error': 'Insufficient balance'}), 400
    return jsonify({'ok': True, 'balance': float(result['balance'])})

@app.route('/api/aviator/cashout', methods=['POST'])
@login_required
def aviator_cashout():
    data = request.json
    username = session['username']
    win_amt = float(data.get('win_amt', 0))
    result = query("""
        UPDATE users SET balance = balance + %s
        WHERE username=%s
        RETURNING balance
    """, (win_amt, username), fetch='one')
    return jsonify({'ok': True, 'balance': float(result['balance'])})

# ─── ADMIN ROUTES ─────────────────────────────────────────────
@app.route('/api/admin/login', methods=['POST'])
def admin_login():
    data = request.json
    username = data.get('username', '')
    password = data.get('password', '')
    user = query("SELECT * FROM users WHERE username=%s AND is_admin=TRUE", (username,), fetch='one')
    if not user or user['password_hash'] != hash_password(password):
        return jsonify({'error': 'Invalid credentials'}), 401
    session['username'] = username
    session['is_admin'] = True
    return jsonify({'ok': True})

@app.route('/api/admin/dashboard')
@admin_required
def admin_dashboard():
    total_users  = query("SELECT COUNT(*) as c FROM users WHERE is_admin=FALSE", fetch='one')['c']
    total_rech   = query("SELECT COALESCE(SUM(amount),0) as s FROM recharges WHERE status='Success'", fetch='one')['s']
    total_with   = query("SELECT COALESCE(SUM(amount),0) as s FROM withdrawals WHERE status='Success'", fetch='one')['s']
    pend_rech    = query("SELECT COUNT(*) as c FROM recharges WHERE status='Pending'", fetch='one')['c']
    pend_with    = query("SELECT COUNT(*) as c FROM withdrawals WHERE status='Pending'", fetch='one')['c']
    total_bets   = query("SELECT COUNT(*) as c FROM bets", fetch='one')['c']
    return jsonify({
        'total_users': total_users,
        'total_recharge': float(total_rech),
        'total_withdraw': float(total_with),
        'pending_recharges': pend_rech,
        'pending_withdrawals': pend_with,
        'total_bets': total_bets,
        'profit': float(total_rech) - float(total_with),
    })

@app.route('/api/admin/users')
@admin_required
def admin_users():
    search = request.args.get('q', '')
    if search:
        rows = query("SELECT * FROM users WHERE username ILIKE %s ORDER BY id DESC", (f'%{search}%',))
    else:
        rows = query("SELECT * FROM users WHERE is_admin=FALSE ORDER BY id DESC LIMIT 200")
    return jsonify({'users': [_safe_user(r) for r in rows]})

@app.route('/api/admin/user/balance', methods=['POST'])
@admin_required
def admin_add_balance():
    data = request.json
    username = data.get('username')
    amount   = float(data.get('amount', 0))
    query("UPDATE users SET balance = balance + %s WHERE username=%s", (amount, username), fetch='none')
    user = query("SELECT * FROM users WHERE username=%s", (username,), fetch='one')
    return jsonify({'ok': True, 'balance': float(user['balance'])})

@app.route('/api/admin/user/block', methods=['POST'])
@admin_required
def admin_block_user():
    data   = request.json
    username = data.get('username')
    status   = data.get('status', 'blocked')
    query("UPDATE users SET status=%s WHERE username=%s", (status, username), fetch='none')
    return jsonify({'ok': True})

@app.route('/api/admin/user/create', methods=['POST'])
@admin_required
def admin_create_user():
    data = request.json
    username = data.get('username', '').strip()
    password = data.get('password', '').strip()
    balance  = float(data.get('balance', 0))
    if not username or not password:
        return jsonify({'error': 'Username and password required'}), 400
    code = rand_code()
    while query("SELECT id FROM users WHERE usercode=%s", (code,), fetch='one'):
        code = rand_code()
    pw_hash = hash_password(password)
    try:
        query("""
            INSERT INTO users (username, password_hash, usercode, balance)
            VALUES (%s, %s, %s, %s)
        """, (username, pw_hash, code, balance), fetch='none')
    except Exception:
        return jsonify({'error': 'Username already exists'}), 409
    return jsonify({'ok': True})

@app.route('/api/admin/recharges')
@admin_required
def admin_recharges():
    status = request.args.get('status', 'all')
    if status == 'all':
        rows = query("SELECT * FROM recharges ORDER BY created_at DESC LIMIT 200")
    else:
        rows = query("SELECT * FROM recharges WHERE status=%s ORDER BY created_at DESC LIMIT 200", (status,))
    return jsonify({'recharges': [dict(r) for r in rows]})

@app.route('/api/admin/recharge/approve', methods=['POST'])
@admin_required
def admin_approve_recharge():
    rid = request.json.get('id')
    r = query("SELECT * FROM recharges WHERE id=%s", (rid,), fetch='one')
    if not r or r['status'] != 'Pending':
        return jsonify({'error': 'Not found or already processed'}), 400

    query("UPDATE recharges SET status='Success' WHERE id=%s", (rid,), fetch='none')
    query("""
        UPDATE users SET
            balance = balance + %s,
            total_recharge = total_recharge + %s
        WHERE username=%s
    """, (r['amount'], r['amount'], r['username']), fetch='none')

    # Referral commission
    if r['refby']:
        settings_all = get_all_settings()
        comm_rate = float(settings_all.get('ref_commission', 5)) / 100
        comm = round(float(r['amount']) * comm_rate, 2)
        query("""
            UPDATE users SET
                balance = balance + %s,
                referral_earnings = referral_earnings + %s
            WHERE usercode=%s
        """, (comm, comm, r['refby']), fetch='none')

    return jsonify({'ok': True})

@app.route('/api/admin/recharge/reject', methods=['POST'])
@admin_required
def admin_reject_recharge():
    rid = request.json.get('id')
    query("UPDATE recharges SET status='Failed' WHERE id=%s AND status='Pending'", (rid,), fetch='none')
    return jsonify({'ok': True})

@app.route('/api/admin/withdrawals')
@admin_required
def admin_withdrawals():
    status = request.args.get('status', 'all')
    if status == 'all':
        rows = query("SELECT * FROM withdrawals ORDER BY created_at DESC LIMIT 200")
    else:
        rows = query("SELECT * FROM withdrawals WHERE status=%s ORDER BY created_at DESC LIMIT 200", (status,))
    return jsonify({'withdrawals': [dict(r) for r in rows]})

@app.route('/api/admin/withdrawal/approve', methods=['POST'])
@admin_required
def admin_approve_withdrawal():
    wid = request.json.get('id')
    w = query("SELECT * FROM withdrawals WHERE id=%s", (wid,), fetch='one')
    if not w or w['status'] != 'Pending':
        return jsonify({'error': 'Not found or already processed'}), 400
    query("UPDATE withdrawals SET status='Success' WHERE id=%s", (wid,), fetch='none')
    query("UPDATE users SET total_withdraw = total_withdraw + %s WHERE username=%s",
          (w['amount'], w['username']), fetch='none')
    return jsonify({'ok': True})

@app.route('/api/admin/withdrawal/reject', methods=['POST'])
@admin_required
def admin_reject_withdrawal():
    wid = request.json.get('id')
    w = query("SELECT * FROM withdrawals WHERE id=%s AND status='Pending'", (wid,), fetch='one')
    if not w:
        return jsonify({'error': 'Not found'}), 400
    # Refund balance
    query("UPDATE users SET balance = balance + %s WHERE username=%s",
          (w['amount'], w['username']), fetch='none')
    query("UPDATE withdrawals SET status='Failed' WHERE id=%s", (wid,), fetch='none')
    return jsonify({'ok': True})

@app.route('/api/admin/bets')
@admin_required
def admin_bets():
    status = request.args.get('status', 'all')
    if status == 'all':
        rows = query("SELECT * FROM bets ORDER BY created_at DESC LIMIT 300")
    else:
        rows = query("SELECT * FROM bets WHERE status=%s ORDER BY created_at DESC LIMIT 300", (status,))
    return jsonify({'bets': [dict(r) for r in rows]})

@app.route('/api/admin/history')
@admin_required
def admin_history():
    rows = query("SELECT * FROM game_history ORDER BY created_at DESC LIMIT 100")
    return jsonify({'history': [dict(r) for r in rows]})

@app.route('/api/admin/settings', methods=['GET'])
@admin_required
def admin_get_settings():
    return jsonify(get_all_settings())

@app.route('/api/admin/settings', methods=['POST'])
@admin_required
def admin_save_settings():
    data = request.json
    allowed = ['upi','notice','min_recharge','min_withdraw','color_mult',
               'num_mult','violet_mult','game_active','maintenance','ref_commission']
    for key in allowed:
        if key in data:
            query("UPDATE settings SET value=%s WHERE key=%s", (str(data[key]), key), fetch='none')
    return jsonify({'ok': True})

@app.route('/api/admin/force-result', methods=['POST'])
@admin_required
def admin_force_result():
    """Admin can force a specific result number"""
    data = request.json
    num = int(data.get('number', 0))
    mode = int(data.get('mode', 1))
    period = data.get('period', '')
    rd = get_num_data(num)

    query("""
        INSERT INTO game_history (period, number, color, big_small, mode)
        VALUES (%s, %s, %s, %s, %s)
        ON CONFLICT DO NOTHING
    """, (period, num, rd['color'], rd['bigSmall'], mode), fetch='none')

    return jsonify({'ok': True, 'result': rd})

# ─── HEALTH CHECK ─────────────────────────────────────────────
@app.route('/health')
def health():
    return jsonify({'status': 'ok'})

# ─── STARTUP ──────────────────────────────────────────────────
if __name__ == '__main__':
    init_db()
    port = int(os.environ.get('PORT', 5000))
    app.run(host='0.0.0.0', port=port, debug=False)
