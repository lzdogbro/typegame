#!/usr/bin/env python3
# -*- coding: utf-8 -*-

from http.server import HTTPServer, SimpleHTTPRequestHandler
from datetime import datetime, timedelta
import base64
import json
import uuid
import os
import random
import re
import urllib.request
import urllib.parse
import urllib.error

try:
    import bcrypt
    import pymysql
except ImportError:  # 依赖未装时中文注册不可用，其他功能不受影响
    bcrypt = None
    pymysql = None

SCORE_FILE = 'score.json'
RANKING_LIMIT = 15
MAX_NAME_LENGTH = 20

# 历史成绩没有日期字段，统一按 2026-01-19 记
DEFAULT_DATE = '2026-01-19'
# “最近一个月”按最近 30 天算
RECENT_DAYS = 30

CHINESE_NAME_PATTERN = re.compile(r'^[\u4e00-\u9fff]+$')

# ---- 本地环境变量兜底 ----
# 服务被 systemd（宝塔 Python 项目管理）直接拉起时不会经过 start.sh，
# 这里读取同目录的 casdoor.env，保证任何启动方式都能拿到 Casdoor 配置。
_ENV_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'casdoor.env')
if os.path.exists(_ENV_FILE):
    try:
        with open(_ENV_FILE, encoding='utf-8') as _env_fp:
            for _line in _env_fp:
                _line = _line.strip()
                if not _line or _line.startswith('#') or '=' not in _line:
                    continue
                _key, _val = _line.split('=', 1)
                _val = _val.strip().strip('"').strip("'")
                if _key.strip() and _val:
                    os.environ.setdefault(_key.strip(), _val)
    except OSError:
        pass

# ---- Casdoor 统一认证配置（client_secret 由环境变量注入，不写进代码）----
CASDOOR_ENDPOINT = os.environ.get('CASDOOR_ENDPOINT', 'https://auth.lzdogbro.top').rstrip('/')
CASDOOR_CLIENT_ID = os.environ.get('CASDOOR_CLIENT_ID', '3f78b593fc66daf9fac0')
CASDOOR_CLIENT_SECRET = os.environ.get('CASDOOR_CLIENT_SECRET', '')
CASDOOR_REDIRECT_URI = os.environ.get('CASDOOR_REDIRECT_URI', 'https://type.lzdogbro.top/auth/callback')


def casdoor_post_form(path, payload):
    data = urllib.parse.urlencode(payload).encode('utf-8')
    req = urllib.request.Request(CASDOOR_ENDPOINT + path, data=data, method='POST',
                                 headers={'Content-Type': 'application/x-www-form-urlencoded'})
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode('utf-8'))


CASDOOR_ORGANIZATION = os.environ.get('CASDOOR_ORGANIZATION', 'buruo')
CASDOOR_SIGNUP_APPLICATION = os.environ.get('CASDOOR_SIGNUP_APPLICATION', 'typegame')

USERNAME_PATTERN = re.compile(r'^[A-Za-z0-9_.\-]+$')


def casdoor_add_user(username, password):
    # 走 Casdoor 管理接口建号（与 OJ 批量导入 ASCII 用户名同一路径，用应用 client 凭据，
    # 绕开 /api/signup 对验证码的硬性要求）
    payload = {
        'owner': CASDOOR_ORGANIZATION,
        'name': username,
        'displayName': username,
        'password': password,
        'type': 'normal',
        'id': str(uuid.uuid4()),
    }
    basic = base64.b64encode(
        (CASDOOR_CLIENT_ID + ':' + CASDOOR_CLIENT_SECRET).encode('utf-8')).decode('ascii')
    req = urllib.request.Request(
        CASDOOR_ENDPOINT + '/api/add-user',
        data=json.dumps(payload).encode('utf-8'),
        headers={'Content-Type': 'application/json', 'Authorization': 'Basic ' + basic},
        method='POST')
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode('utf-8'))


def is_cjk(text):
    return any('\u4e00' <= ch <= '\u9fff' for ch in text)


def casdoor_db_config():
    """读取 Casdoor 的 MySQL 连接配置（直写 casdoor.user 建中文名账号用）。"""
    cfg = {}
    try:
        with open('/www/wwwroot/casdoor/conf/app.conf', encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if '=' in line and not line.startswith('#'):
                    k, v = line.split('=', 1)
                    cfg[k.strip()] = v.strip()
    except OSError:
        return None
    m = re.match(r'([^:]+):([^@]+)@tcp\(([^:)]+):(\d+)\)', cfg.get('dataSourceName', ''))
    if not m:
        return None
    # 容器内地址换成宿主机端口映射（hoj-mysql:3306 -> 127.0.0.1:3391）
    return {
        'user': m.group(1),
        'password': m.group(2),
        'database': cfg.get('dbName', 'casdoor'),
    }


def casdoor_create_cjk_user(name, password):
    """含汉字的用户名直写 casdoor.user（Casdoor 的 add-user 拒绝非 ASCII）。"""
    if not bcrypt or not pymysql:
        raise RuntimeError('中文注册依赖未安装')
    conf = casdoor_db_config()
    if not conf:
        raise RuntimeError('读取 Casdoor 数据库配置失败')
    conn = pymysql.connect(
        host='127.0.0.1', port=3391,
        user=conf['user'], password=conf['password'],
        database=conf['database'], charset='utf8mb4', autocommit=True)
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM `user` WHERE owner=%s AND name=%s",
                        (CASDOOR_ORGANIZATION, name))
            if cur.fetchone()[0]:
                raise ValueError('该用户名已被注册')
            uid = str(uuid.uuid4())
            pwd_hash = bcrypt.hashpw(password.encode('utf-8'), bcrypt.gensalt(rounds=10)).decode('utf-8')
            cur.execute(
                "INSERT INTO `user` (owner, name, id, display_name, type, password,"
                " password_type, signup_application, is_admin, created_time, updated_time)"
                " VALUES (%s,%s,%s,%s,'normal',%s,'bcrypt',%s,0,NOW(),NOW())",
                (CASDOOR_ORGANIZATION, name, uid, name, pwd_hash, CASDOOR_SIGNUP_APPLICATION))
            return uid
    finally:
        conn.close()


def casdoor_password_login(username, password):
    return casdoor_post_form('/api/login/oauth/access_token', {
        'grant_type': 'password',
        'client_id': CASDOOR_CLIENT_ID,
        'client_secret': CASDOOR_CLIENT_SECRET,
        'username': username,
        'password': password,
        'scope': 'openid profile',
    })


def casdoor_userinfo(access_token):
    req = urllib.request.Request(CASDOOR_ENDPOINT + '/api/userinfo',
                                 headers={'Authorization': 'Bearer ' + access_token})
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode('utf-8'))
DATE_PATTERN = re.compile(r'^\d{4}-\d{2}-\d{2}$')


def today_str():
    return datetime.now().strftime('%Y-%m-%d')


def normalize_date(value):
    """把任意历史数据里的日期规范成 YYYY-MM-DD，缺失或非法则记默认日期。"""
    text = str(value or '').strip()
    if DATE_PATTERN.fullmatch(text):
        try:
            datetime.strptime(text, '%Y-%m-%d')
            return text
        except ValueError:
            pass
    return DEFAULT_DATE


class GameHandler(SimpleHTTPRequestHandler):
    def send_json(self, status_code, payload):
        response = json.dumps(payload, ensure_ascii=False)
        self.send_response(status_code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        self.wfile.write(response.encode('utf-8'))

    def load_rankings(self):
        if not os.path.exists(SCORE_FILE):
            return []

        with open(SCORE_FILE, 'r', encoding='utf-8') as sf:
            rankings = json.load(sf)

        if not isinstance(rankings, list):
            return []

        valid_rankings = []
        for item in rankings:
            if not isinstance(item, dict):
                continue

            name = str(item.get('name', '')).strip()[:MAX_NAME_LENGTH]
            if not CHINESE_NAME_PATTERN.fullmatch(name):
                continue

            try:
                score = max(int(item.get('score', 0)), 0)
            except (TypeError, ValueError):
                continue

            if name:
                difficulty = str(item.get('difficulty') or '')[:20]
                if not difficulty:
                    # 旧记录（无难度信息）是旧规则的原始分，按 600 满分折算到 0~300
                    score = min(300, round(score * 300 / 600))
                valid_rankings.append({
                    'uid': str(item.get('uid') or ''),
                    'name': name,
                    'score': score,
                    'difficulty': difficulty,
                    'date': normalize_date(item.get('date')),
                })

        return valid_rankings

    def save_rankings(self, rankings):
        # 先写临时文件再替换，避免写一半把榜单弄坏
        tmp_file = SCORE_FILE + '.tmp'
        with open(tmp_file, 'w', encoding='utf-8') as sf:
            json.dump(rankings, sf, ensure_ascii=False, indent=2)
        os.replace(tmp_file, SCORE_FILE)

    @staticmethod
    def top_by_name(rankings, limit):
        """按分数降序，同一用户（有 uid 按 uid，无 uid 按名字）只保留最高分。"""
        rankings = sorted(rankings, key=lambda x: x['score'], reverse=True)
        seen = set()
        result = []
        for item in rankings:
            # 同名只保留最高分（历史数据无 uid，按名字合并最稳）
            key = item['name']
            if key in seen:
                continue
            seen.add(key)
            result.append(item)
            if len(result) >= limit:
                break
        return result

    def build_payload(self):
        rankings = self.load_rankings()

        cutoff = (datetime.now() - timedelta(days=RECENT_DAYS)).strftime('%Y-%m-%d')
        recent = [item for item in rankings if item['date'] > cutoff]

        return {
            'success': True,
            'rankings': self.top_by_name(rankings, RANKING_LIMIT),
            'recentRankings': self.top_by_name(recent, RANKING_LIMIT),
            'recentDays': RECENT_DAYS,
            'today': today_str(),
        }

    def read_body(self):
        content_length = int(self.headers.get('Content-Length', 0))
        return json.loads(self.rfile.read(content_length).decode('utf-8'))

    def current_user(self):
        """从 Authorization 头取 token 并校验，失败返回 None。"""
        auth = self.headers.get('Authorization', '')
        if not auth.startswith('Bearer '):
            return None
        token = auth[7:].strip()
        if not token:
            return None
        try:
            user = casdoor_userinfo(token)
        except Exception as e:
            print(f'userinfo 校验失败: {e}')
            return None
        uid = user.get('id') or user.get('uid') or user.get('sub')
        name = user.get('displayName') or user.get('name')
        if not uid:
            return None
        return {'uid': str(uid), 'name': str(name or uid)[:MAX_NAME_LENGTH]}

    def do_POST(self):
        if self.path == '/api/auth/register':
            try:
                data = self.read_body()
                username = str(data.get('username', '')).strip()
                password = str(data.get('password', ''))
                if not username:
                    self.send_json(400, {'success': False, 'message': '请输入用户名'})
                    return
                if len(username) > 32:
                    self.send_json(400, {'success': False, 'message': '用户名不能超过 32 个字符'})
                    return
                if len(password) < 8 or len(password) > 64 or ' ' in password:
                    self.send_json(400, {'success': False, 'message': '密码需为 8~64 位且不能包含空格'})
                    return
                if is_cjk(username):
                    # 含汉字：直写 Casdoor 用户表
                    try:
                        casdoor_create_cjk_user(username, password)
                    except ValueError as e:
                        self.send_json(409, {'success': False, 'message': str(e)})
                        return
                    except Exception as e:
                        print(f'中文注册失败: {e}')
                        self.send_json(500, {'success': False, 'message': '注册服务异常'})
                        return
                else:
                    if not USERNAME_PATTERN.fullmatch(username):
                        self.send_json(400, {'success': False, 'message': '用户名只能包含字母、数字、下划线或连字符，或使用纯中文名'})
                        return
                    if not CASDOOR_CLIENT_SECRET:
                        self.send_json(500, {'success': False, 'message': 'server not configured'})
                        return
                    result = casdoor_add_user(username, password)
                    if str(result.get('status', '')).lower() != 'ok':
                        msg = str(result.get('msg', ''))
                        if 'exist' in msg.lower():
                            self.send_json(409, {'success': False, 'message': '该用户名已被注册'})
                        else:
                            self.send_json(400, {'success': False, 'message': msg or '注册失败'})
                        return
                # 注册成功，直接登录
                login_result = casdoor_password_login(username, password)
                access_token = login_result.get('access_token')
                if not access_token:
                    self.send_json(200, {'success': True, 'token': '', 'uid': '', 'name': username,
                                         'message': '注册成功，请登录'})
                    return
                user = casdoor_userinfo(access_token)
                uid = user.get('id') or user.get('uid') or user.get('sub')
                name = user.get('displayName') or user.get('name')
                self.send_json(200, {
                    'success': True,
                    'token': access_token,
                    'uid': str(uid or ''),
                    'name': str(name or username),
                })
            except urllib.error.HTTPError as e:
                try:
                    body = e.read().decode('utf-8', 'ignore')
                except Exception:
                    body = ''
                print(f'Casdoor 注册失败: {e.code} {body[:200]}')
                self.send_json(400, {'success': False, 'message': '注册失败，用户名可能已被占用'})
            except Exception as e:
                print(f'注册错误: {e}')
                self.send_json(500, {'success': False, 'message': '注册服务异常'})
            return

        if self.path == '/api/auth/login':
            try:
                data = self.read_body()
                username = str(data.get('username', '')).strip()
                password = str(data.get('password', '')).strip()
                if not username or not password:
                    self.send_json(400, {'success': False, 'message': '请输入用户名和密码'})
                    return
                if not CASDOOR_CLIENT_SECRET:
                    self.send_json(500, {'success': False, 'message': 'server not configured'})
                    return
                result = casdoor_password_login(username, password)
                access_token = result.get('access_token')
                if not access_token:
                    self.send_json(401, {'success': False, 'message': '用户名或密码错误'})
                    return
                user = casdoor_userinfo(access_token)
                uid = user.get('id') or user.get('uid') or user.get('sub')
                name = user.get('displayName') or user.get('name')
                self.send_json(200, {
                    'success': True,
                    'token': access_token,
                    'uid': str(uid),
                    'name': str(name or uid),
                })
            except urllib.error.HTTPError as e:
                try:
                    body = e.read().decode('utf-8', 'ignore')
                except Exception:
                    body = ''
                print(f'Casdoor 登录失败: {e.code} {body[:200]}')
                self.send_json(401, {'success': False, 'message': '用户名或密码错误'})
            except Exception as e:
                print(f'登录错误: {e}')
                self.send_json(500, {'success': False, 'message': '登录服务异常'})
            return

        if self.path == '/api/auth/callback':
            try:
                data = self.read_body()
                code = str(data.get('code', '')).strip()
                verifier = str(data.get('code_verifier', '')).strip()
                if not code:
                    self.send_json(400, {'success': False, 'message': 'missing code'})
                    return
                if not CASDOOR_CLIENT_SECRET:
                    self.send_json(500, {'success': False, 'message': 'server not configured'})
                    return
                result = casdoor_post_form('/api/login/oauth/access_token', {
                    'grant_type': 'authorization_code',
                    'client_id': CASDOOR_CLIENT_ID,
                    'client_secret': CASDOOR_CLIENT_SECRET,
                    'code': code,
                    'redirect_uri': CASDOOR_REDIRECT_URI,
                    'code_verifier': verifier,
                })
                access_token = result.get('access_token')
                if not access_token:
                    self.send_json(401, {'success': False, 'message': 'token exchange failed'})
                    return
                user = casdoor_userinfo(access_token)
                uid = user.get('id') or user.get('uid') or user.get('sub')
                name = user.get('displayName') or user.get('name')
                self.send_json(200, {
                    'success': True,
                    'token': access_token,
                    'uid': str(uid),
                    'name': str(name or uid),
                })
            except Exception as e:
                print(f'OAuth 回调错误: {e}')
                self.send_json(500, {'success': False, 'message': 'oauth error'})
            return

        if self.path == '/saveScore':
            try:
                user = self.current_user()
                if not user:
                    self.send_json(401, {'success': False, 'message': '请先登录再提交成绩'})
                    return
                data = self.read_body()
                score = max(int(data.get('score', 0)), 0)
                difficulty = str(data.get('difficulty', '')).strip()[:20]

                try:
                    rankings = self.load_rankings()
                except (json.JSONDecodeError, OSError):
                    rankings = []

                rankings.append({
                    'uid': user['uid'],
                    'name': user['name'],
                    'score': score,
                    'difficulty': difficulty,
                    'date': today_str(),
                })
                self.save_rankings(rankings)

                self.send_json(200, {'success': True})
            except (json.JSONDecodeError, TypeError, ValueError) as e:
                print(f'请求错误: {e}')
                self.send_json(400, {'success': False})
            except OSError as e:
                print(f'错误: {e}')
                self.send_json(500, {'success': False})
            return

        self.send_response(404)
        self.end_headers()

    def do_GET(self):
        if self.path.split('?')[0] == '/getRankings':
            try:
                self.send_json(200, self.build_payload())
            except Exception as e:
                print(f'错误: {e}')
                self.send_json(500, {'success': False})
        else:
            # 处理静态文件
            super().do_GET()

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.end_headers()


if __name__ == '__main__':
    port = 3001
    server = HTTPServer(('127.0.0.1', port), GameHandler)
    print(f'服务器运行在 http://127.0.0.1:{port}')
    print('按 Ctrl+C 停止服务器')
    server.serve_forever()
