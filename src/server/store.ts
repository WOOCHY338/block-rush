// Persistence layer (SQLite via node:sqlite). All access is synchronous and single-process,
// so read-modify-write sequences on a profile are atomic with respect to other requests.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { type Profile, newProfile, normalizeProfile, toPublic, type PublicProfile } from '../shared/profile.ts';
import { type MapData, type MapSettings, sanitizeSettings } from '../shared/map.ts';
import type { MapFull, MapSummary, MapStatus } from '../shared/protocol.ts';
import { OFFICIAL_MAPS } from '../shared/officialMaps.ts';
import { dayKey } from '../shared/cosmetics.ts';

export const SYSTEM_USER_ID = 'u-system';

export class Store {
  readonly db: DatabaseSync;

  constructor(file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
    this.migrate();
    this.seed();
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        token_hash TEXT UNIQUE NOT NULL,
        nickname TEXT NOT NULL,
        nickname_key TEXT UNIQUE NOT NULL,
        profile TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS maps (
        id TEXT PRIMARY KEY,
        author_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        difficulty INTEGER NOT NULL,
        theme TEXT NOT NULL,
        bgm TEXT NOT NULL,
        air_jumps INTEGER NOT NULL DEFAULT 0,
        data TEXT NOT NULL,
        w INTEGER NOT NULL,
        h INTEGER NOT NULL,
        thumbnail TEXT,
        status TEXT NOT NULL DEFAULT 'draft',
        is_public INTEGER NOT NULL DEFAULT 1,
        official INTEGER NOT NULL DEFAULT 0,
        plays INTEGER NOT NULL DEFAULT 0,
        likes INTEGER NOT NULL DEFAULT 0,
        clears INTEGER NOT NULL DEFAULT 0,
        clear_ms_total INTEGER NOT NULL DEFAULT 0,
        best_ms INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        published_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS maps_author ON maps(author_id);
      CREATE INDEX IF NOT EXISTS maps_pub ON maps(status, is_public, published_at);
      CREATE TABLE IF NOT EXISTS likes (
        user_id TEXT NOT NULL,
        map_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, map_id)
      );
      CREATE INDEX IF NOT EXISTS likes_map ON likes(map_id, created_at);
      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        map_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        ms INTEGER NOT NULL,
        mode TEXT NOT NULL,
        day TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS runs_map ON runs(map_id, ms);
      CREATE INDEX IF NOT EXISTS runs_user_day ON runs(user_id, map_id, day);
      CREATE TABLE IF NOT EXISTS room_hearts (
        owner_id TEXT NOT NULL,
        visitor_id TEXT NOT NULL,
        day TEXT NOT NULL,
        PRIMARY KEY (owner_id, visitor_id, day)
      );
    `);
  }

  private seed() {
    const now = Date.now();
    const sys = this.db.prepare('SELECT id FROM users WHERE id = ?').get(SYSTEM_USER_ID);
    if (!sys) {
      const p = newProfile(SYSTEM_USER_ID, 'BLOCK RUSH', now);
      this.db.prepare('INSERT INTO users (id, token_hash, nickname, nickname_key, profile, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(SYSTEM_USER_ID, 'system:' + crypto.randomBytes(16).toString('hex'), 'BLOCK RUSH', 'block rush', JSON.stringify(p), now, now);
    }
    // Official maps are upserted on every boot so design fixes ship automatically (stats are kept).
    OFFICIAL_MAPS.forEach((m, i) => {
      const exists = this.db.prepare('SELECT id FROM maps WHERE id = ?').get(m.id);
      const s = m.settings;
      // earlier entries are the beginner maps: give them the newest timestamps so they lead the lists
      const created = now - i * 60_000 - 86400_000 * 3;
      if (exists) {
        this.db.prepare('UPDATE maps SET name=?, description=?, difficulty=?, theme=?, bgm=?, air_jumps=?, data=?, w=?, h=?, created_at=?, published_at=? WHERE id=?')
          .run(s.name, s.description, s.difficulty, s.theme, s.bgm, s.airJumps, JSON.stringify(m.data), m.data.w, m.data.h, created, created, m.id);
      } else {
        this.db.prepare(`INSERT INTO maps (id, author_id, name, description, difficulty, theme, bgm, air_jumps, data, w, h, thumbnail, status, is_public, official, created_at, updated_at, published_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'published', 1, 1, ?, ?, ?)`)
          .run(m.id, SYSTEM_USER_ID, s.name, s.description, s.difficulty, s.theme, s.bgm, s.airJumps, JSON.stringify(m.data), m.data.w, m.data.h, created, created, created);
      }
    });
  }

  // ---------------------------------------------------------------- users

  static hashToken(token: string) {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  nicknameTaken(nickname: string, exceptId?: string): boolean {
    const row = this.db.prepare('SELECT id FROM users WHERE nickname_key = ?').get(nickname.toLowerCase()) as { id: string } | undefined;
    return !!row && row.id !== exceptId;
  }

  createUser(nickname: string): { token: string; profile: Profile } {
    const id = 'u-' + crypto.randomBytes(6).toString('base64url');
    const token = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    const p = newProfile(id, nickname, now, crypto.randomInt(4));
    this.db.prepare('INSERT INTO users (id, token_hash, nickname, nickname_key, profile, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, Store.hashToken(token), nickname, nickname.toLowerCase(), JSON.stringify(p), now, now);
    return { token, profile: p };
  }

  userByToken(token: string): Profile | null {
    if (!token || token.length > 200) return null;
    const row = this.db.prepare('SELECT profile FROM users WHERE token_hash = ?').get(Store.hashToken(token)) as { profile: string } | undefined;
    return row ? normalizeProfile(JSON.parse(row.profile), Date.now()) : null;
  }

  getProfile(id: string): Profile | null {
    const row = this.db.prepare('SELECT profile FROM users WHERE id = ?').get(id) as { profile: string } | undefined;
    return row ? normalizeProfile(JSON.parse(row.profile), Date.now()) : null;
  }

  saveProfile(p: Profile) {
    this.db.prepare('UPDATE users SET profile = ?, nickname = ?, nickname_key = ?, last_seen = ? WHERE id = ?')
      .run(JSON.stringify(p), p.nickname, p.nickname.toLowerCase(), Date.now(), p.id);
  }

  /** Load → mutate → save in one synchronous step. */
  mutateProfile<T>(id: string, fn: (p: Profile) => T): { profile: Profile; result: T } | null {
    const p = this.getProfile(id);
    if (!p) return null;
    const result = fn(p);
    this.saveProfile(p);
    return { profile: p, result };
  }

  publicProfile(id: string): PublicProfile | null {
    const p = this.getProfile(id);
    return p ? toPublic(p) : null;
  }

  heartRoom(ownerId: string, visitorId: string): { ok: boolean; hearts: number } {
    const day = dayKey(Date.now());
    const r = this.db.prepare('INSERT OR IGNORE INTO room_hearts (owner_id, visitor_id, day) VALUES (?, ?, ?)').run(ownerId, visitorId, day);
    if (r.changes === 0) return { ok: false, hearts: this.getProfile(ownerId)?.roomHearts ?? 0 };
    const res = this.mutateProfile(ownerId, (p) => { p.roomHearts++; return p.roomHearts; });
    return { ok: true, hearts: res?.result ?? 0 };
  }

  topCreators(limit = 20) {
    return this.db.prepare(`
      SELECT m.author_id AS id, u.nickname AS nickname, COUNT(*) AS maps, SUM(m.likes) AS likes, SUM(m.plays) AS plays
      FROM maps m JOIN users u ON u.id = m.author_id
      WHERE m.status = 'published' AND m.is_public = 1 AND m.official = 0
      GROUP BY m.author_id ORDER BY likes DESC, plays DESC LIMIT ?`).all(limit) as { id: string; nickname: string; maps: number; likes: number; plays: number }[];
  }

  // ---------------------------------------------------------------- maps

  private static summaryCols = `m.id, m.author_id, u.nickname AS author_name, m.name, m.description, m.difficulty, m.theme, m.bgm, m.air_jumps,
    m.w, m.h, m.thumbnail, m.status, m.is_public, m.official, m.plays, m.likes, m.clears, m.clear_ms_total, m.best_ms, m.created_at, m.updated_at, m.published_at`;

  private rowToSummary(r: Record<string, unknown>): MapSummary {
    const clears = Number(r.clears);
    return {
      id: String(r.id),
      authorId: String(r.author_id),
      authorName: String(r.author_name ?? '알 수 없음'),
      name: String(r.name),
      description: String(r.description ?? ''),
      difficulty: Number(r.difficulty),
      theme: r.theme as MapSummary['theme'],
      bgm: r.bgm as MapSummary['bgm'],
      airJumps: Number(r.air_jumps),
      status: r.status as MapStatus,
      isPublic: Number(r.is_public) === 1,
      official: Number(r.official) === 1,
      plays: Number(r.plays),
      likes: Number(r.likes),
      clears,
      avgClearMs: clears > 0 ? Math.round(Number(r.clear_ms_total) / clears) : null,
      bestMs: r.best_ms == null ? null : Number(r.best_ms),
      w: Number(r.w),
      h: Number(r.h),
      thumbnail: (r.thumbnail as string) ?? null,
      createdAt: Number(r.published_at ?? r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  getMap(id: string, viewerId?: string): MapFull | null {
    const r = this.db.prepare(`SELECT ${Store.summaryCols}, m.data FROM maps m LEFT JOIN users u ON u.id = m.author_id WHERE m.id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    const s = this.rowToSummary(r);
    if (viewerId) s.likedByMe = !!this.db.prepare('SELECT 1 FROM likes WHERE user_id = ? AND map_id = ?').get(viewerId, id);
    return { ...s, data: JSON.parse(String(r.data)) as MapData };
  }

  getMapSummary(id: string): MapSummary | null {
    const r = this.db.prepare(`SELECT ${Store.summaryCols} FROM maps m LEFT JOIN users u ON u.id = m.author_id WHERE m.id = ?`).get(id) as Record<string, unknown> | undefined;
    return r ? this.rowToSummary(r) : null;
  }

  listMaps(q: { sort?: string; difficulty?: number; search?: string; authorId?: string; limit?: number; offset?: number; viewerId?: string; includePrivate?: boolean }): { items: MapSummary[]; total: number } {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (q.authorId && q.includePrivate) {
      where.push('m.author_id = ?');
      args.push(q.authorId);
    } else {
      where.push("m.status = 'published' AND m.is_public = 1");
      if (q.authorId) { where.push('m.author_id = ?'); args.push(q.authorId); }
    }
    if (q.difficulty && q.difficulty >= 1 && q.difficulty <= 5) { where.push('m.difficulty = ?'); args.push(q.difficulty); }
    if (q.search) {
      const like = '%' + q.search.replace(/[%_\\]/g, (c) => '\\' + c).slice(0, 40) + '%';
      where.push("(m.name LIKE ? ESCAPE '\\' OR m.description LIKE ? ESCAPE '\\' OR u.nickname LIKE ? ESCAPE '\\')");
      args.push(like, like, like);
    }
    const now = Date.now();
    let order: string;
    switch (q.sort) {
      case 'new': order = 'COALESCE(m.published_at, m.updated_at) DESC'; break;
      case 'plays': order = 'm.plays DESC, m.likes DESC'; break;
      case 'popular':
        order = `(SELECT COUNT(*) FROM likes l WHERE l.map_id = m.id AND l.created_at > ${now - 7 * 86400_000}) DESC, m.likes DESC, m.plays DESC`;
        break;
      case 'updated': order = 'm.updated_at DESC'; break;
      default: // recommended: engagement weighted by freshness, official maps get a boost
        order = `((m.likes * 4.0 + m.plays + m.clears * 2.0 + m.official * 40.0 + 5.0) / (((${now} - COALESCE(m.published_at, m.created_at)) / 86400000.0) + 3.0)) DESC`;
    }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const limit = Math.max(1, Math.min(60, q.limit ?? 24));
    const offset = Math.max(0, Math.min(10_000, q.offset ?? 0));
    const rows = this.db.prepare(`SELECT ${Store.summaryCols} FROM maps m LEFT JOIN users u ON u.id = m.author_id ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, limit, offset) as Record<string, unknown>[];
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM maps m LEFT JOIN users u ON u.id = m.author_id ${whereSql}`).get(...args) as { n: number }).n;
    const items = rows.map((r) => this.rowToSummary(r));
    if (q.viewerId && items.length) {
      const liked = new Set((this.db.prepare(`SELECT map_id FROM likes WHERE user_id = ? AND map_id IN (${items.map(() => '?').join(',')})`)
        .all(q.viewerId, ...items.map((i) => i.id)) as { map_id: string }[]).map((r) => r.map_id));
      for (const it of items) it.likedByMe = liked.has(it.id);
    }
    return { items, total: Number(total) };
  }

  randomPublishedMap(): MapSummary | null {
    const r = this.db.prepare(`SELECT ${Store.summaryCols} FROM maps m LEFT JOIN users u ON u.id = m.author_id WHERE m.status = 'published' AND m.is_public = 1 ORDER BY RANDOM() LIMIT 1`).get() as Record<string, unknown> | undefined;
    return r ? this.rowToSummary(r) : null;
  }

  createMap(authorId: string, settings: MapSettings, data: MapData, thumbnail: string | null): string {
    const id = 'm-' + crypto.randomBytes(6).toString('base64url');
    const now = Date.now();
    const s = sanitizeSettings(settings);
    this.db.prepare(`INSERT INTO maps (id, author_id, name, description, difficulty, theme, bgm, air_jumps, data, w, h, thumbnail, status, is_public, official, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 1, 0, ?, ?)`)
      .run(id, authorId, s.name, s.description, s.difficulty, s.theme, s.bgm, s.airJumps, JSON.stringify(data), data.w, data.h, thumbnail, now, now);
    return id;
  }

  updateMap(id: string, settings: MapSettings, data: MapData, thumbnail: string | null) {
    const s = sanitizeSettings(settings);
    this.db.prepare('UPDATE maps SET name=?, description=?, difficulty=?, theme=?, bgm=?, air_jumps=?, data=?, w=?, h=?, thumbnail=COALESCE(?, thumbnail), updated_at=? WHERE id=?')
      .run(s.name, s.description, s.difficulty, s.theme, s.bgm, s.airJumps, JSON.stringify(data), data.w, data.h, thumbnail, Date.now(), id);
  }

  setMapStatus(id: string, status: MapStatus) {
    const now = Date.now();
    this.db.prepare('UPDATE maps SET status = ?, published_at = CASE WHEN ? = \'published\' THEN COALESCE(published_at, ?) ELSE published_at END, updated_at = ? WHERE id = ?')
      .run(status, status, now, now, id);
  }

  setMapPublic(id: string, isPublic: boolean) {
    this.db.prepare('UPDATE maps SET is_public = ?, updated_at = ? WHERE id = ?').run(isPublic ? 1 : 0, Date.now(), id);
  }

  deleteMap(id: string) {
    this.db.prepare('DELETE FROM likes WHERE map_id = ?').run(id);
    this.db.prepare('DELETE FROM runs WHERE map_id = ?').run(id);
    this.db.prepare('DELETE FROM maps WHERE id = ?').run(id);
  }

  toggleLike(userId: string, mapId: string): { liked: boolean; likes: number } {
    const had = this.db.prepare('SELECT 1 FROM likes WHERE user_id = ? AND map_id = ?').get(userId, mapId);
    if (had) {
      this.db.prepare('DELETE FROM likes WHERE user_id = ? AND map_id = ?').run(userId, mapId);
      this.db.prepare('UPDATE maps SET likes = MAX(0, likes - 1) WHERE id = ?').run(mapId);
    } else {
      this.db.prepare('INSERT INTO likes (user_id, map_id, created_at) VALUES (?, ?, ?)').run(userId, mapId, Date.now());
      this.db.prepare('UPDATE maps SET likes = likes + 1 WHERE id = ?').run(mapId);
    }
    const likes = (this.db.prepare('SELECT likes FROM maps WHERE id = ?').get(mapId) as { likes: number }).likes;
    return { liked: !had, likes };
  }

  addPlays(mapId: string, n: number) {
    this.db.prepare('UPDATE maps SET plays = plays + ? WHERE id = ?').run(n, mapId);
  }

  /** Record a verified clear. Returns whether it was this user's first clear of this map today. */
  recordClear(mapId: string, userId: string, ms: number, mode: 'solo' | 'race'): { firstToday: boolean; personalBest: boolean } {
    const now = Date.now();
    const day = dayKey(now);
    const prevToday = this.db.prepare('SELECT 1 FROM runs WHERE user_id = ? AND map_id = ? AND day = ? LIMIT 1').get(userId, mapId, day);
    const pb = this.db.prepare('SELECT MIN(ms) AS ms FROM runs WHERE user_id = ? AND map_id = ?').get(userId, mapId) as { ms: number | null };
    this.db.prepare('INSERT INTO runs (map_id, user_id, ms, mode, day, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(mapId, userId, ms, mode, day, now);
    this.db.prepare('UPDATE maps SET clears = clears + 1, clear_ms_total = clear_ms_total + ?, best_ms = CASE WHEN best_ms IS NULL OR ? < best_ms THEN ? ELSE best_ms END WHERE id = ?')
      .run(ms, ms, ms, mapId);
    return { firstToday: !prevToday, personalBest: pb.ms == null || ms < pb.ms };
  }

  records(mapId: string, limit = 10) {
    return this.db.prepare(`
      SELECT r.user_id AS userId, u.nickname AS nickname, MIN(r.ms) AS ms, u.profile AS profile
      FROM runs r JOIN users u ON u.id = r.user_id
      WHERE r.map_id = ? GROUP BY r.user_id ORDER BY ms ASC LIMIT ?`).all(mapId, limit).map((r) => {
      const row = r as { userId: string; nickname: string; ms: number; profile: string };
      let look = null;
      try { look = JSON.parse(row.profile).look; } catch { /* ignore */ }
      return { userId: row.userId, nickname: row.nickname, ms: row.ms, look };
    });
  }

  countPublishedBy(userId: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM maps WHERE author_id = ? AND status = 'published'").get(userId) as { n: number }).n;
  }
}
