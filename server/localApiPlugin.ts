import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { EXAM_BLUEPRINT_2025 } from '../src/config/blueprint';
import {
  buildRandomFullExamSections,
  buildWrongReviewSections,
  computeStreak,
  getActiveWrongGroupIds,
  getTodayISO,
  gradeAttempt,
  renderSectionGroups,
  smartPickGroups,
} from '../src/lib/examEngine';
import type {
  ExamAttempt,
  OptionKey,
  QuestionGroup,
  SectionType,
  StandardizedExamPackage,
  UserProfile,
} from '../src/types/exam';

interface StoredUser extends UserProfile {
  password: string;
}

interface AnswerLog {
  user_id: string;
  group_id: string;
  question_id: string;
  section_type: SectionType;
  is_correct: boolean;
  answered_at: string;
}

interface LocalDatabase {
  users: StoredUser[];
  groups: QuestionGroup[];
  attempts: ExamAttempt[];
  answer_logs: AnswerLog[];
}

const VALID_SECTIONS = new Set<SectionType>(EXAM_BLUEPRINT_2025.map((b) => b.section_type));
const OPTION_KEYS: OptionKey[] = ['A', 'B', 'C', 'D'];

function sanitizeUser(u: StoredUser): UserProfile {
  const { password: _pw, ...profile } = u;
  const streak = computeStreak(u.practice_dates || []);
  return {
    ...profile,
    current_streak: streak.current,
    longest_streak: Math.max(profile.longest_streak || 0, streak.longest),
  };
}

function readJsonBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 15 * 1024 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function createSampleUploadPack(): StandardizedExamPackage {
  return {
    schema_version: '1.0',
    exam_code: 'SAMPLE-EXTRA',
    exam_title: 'Gói câu hỏi mở rộng (Mẫu kiểm tra Upload)',
    source_file: 'sample-upload',
    groups: [
      {
        id: 'extra-pron-1',
        section_type: 'pronunciation',
        sub_type: null,
        source_exam: 'Gói mở rộng mẫu',
        media_url: null,
        notice_box: null,
        passage_html: null,
        passage_title: null,
        passage_genre: null,
        shared_options: null,
        questions: [
          {
            id: 'extra-pron-1-q1',
            order_in_group: 1,
            prompt: 'Choose the word whose underlined part differs from the other three in pronunciation.',
            options: { A: 'sust<u>ai</u>n', B: 'maint<u>ai</u>n', C: 'cert<u>ai</u>n', D: 'merm<u>ai</u>d' },
            correct_answer: 'C',
            explanation: "'ai' trong 'certain' phát âm là /ə/, còn trong 'sustain', 'maintain', 'mermaid' phát âm là /eɪ/.",
            shuffle_options: true,
          },
        ],
      },
      {
        id: 'extra-notice-1',
        section_type: 'sign_notice',
        sub_type: 'notice',
        source_exam: 'Gói mở rộng mẫu',
        media_url: null,
        notice_box: {
          title: 'LIBRARY NOTICE',
          body: 'SILENCE PLEASE\nSWITCH OFF ALL MOBILE PHONES BEFORE ENTERING',
        },
        passage_html: null,
        passage_title: null,
        passage_genre: null,
        shared_options: null,
        questions: [
          {
            id: 'extra-notice-1-q1',
            order_in_group: 1,
            prompt: 'What does this notice ask visitors to do?',
            options: {
              A: 'Leave their mobile phones outside the library.',
              B: 'Turn off their mobile phones and keep quiet inside.',
              C: 'Speak softly when making phone calls.',
              D: 'Only use mobile phones for studying.',
            },
            correct_answer: 'B',
            explanation: "Thông báo yêu cầu giữ im lặng và tắt điện thoại di động trước khi vào thư viện.",
            shuffle_options: true,
          },
        ],
      },
    ],
  };
}

export function localApiPlugin(projectRoot: string): Plugin {
  const dataDir = path.join(projectRoot, 'data');
  const standardizedDir = path.join(dataDir, 'standardized');
  const publicMediaDir = path.join(projectRoot, 'public', 'exam-media');
  const dbPath = path.join(dataDir, 'db.json');

  function loadAllStandardizedGroups(): QuestionGroup[] {
    const groups: QuestionGroup[] = [];
    if (!fs.existsSync(standardizedDir)) return groups;
    const files = fs
      .readdirSync(standardizedDir)
      .filter((f) => f.endsWith('.json'))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (const file of files) {
      try {
        const pkg = JSON.parse(
          fs.readFileSync(path.join(standardizedDir, file), 'utf-8')
        ) as StandardizedExamPackage;
        if (Array.isArray(pkg.groups)) {
          groups.push(...pkg.groups);
        }
      } catch (e) {
        console.warn(`[Eng10] Skip unreadable file ${file}:`, e);
      }
    }
    return groups;
  }

  function loadOrSeedDb(): LocalDatabase {
    const standardizedGroups = loadAllStandardizedGroups();

    if (fs.existsSync(dbPath)) {
      const parsed = JSON.parse(fs.readFileSync(dbPath, 'utf-8')) as LocalDatabase;
      // Auto-sync any newly added standardized JSON files into db.json without wiping user data
      const existingIds = new Set(parsed.groups.map((g) => g.id));
      let addedNew = false;
      for (const g of standardizedGroups) {
        if (!existingIds.has(g.id)) {
          parsed.groups.push(g);
          addedNew = true;
        }
      }
      if (addedNew) {
        fs.writeFileSync(dbPath, JSON.stringify(parsed, null, 2), 'utf-8');
      }
      return parsed;
    }

    const today = getTodayISO();
    const yesterday = new Date(Date.now() - 86400000);
    const yStr = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(
      yesterday.getDate()
    ).padStart(2, '0')}`;
    const twoDaysAgo = new Date(Date.now() - 2 * 86400000);
    const d2Str = `${twoDaysAgo.getFullYear()}-${String(twoDaysAgo.getMonth() + 1).padStart(2, '0')}-${String(
      twoDaysAgo.getDate()
    ).padStart(2, '0')}`;

    const initialDb: LocalDatabase = {
      users: [
        {
          id: 'u-student-demo',
          email: 'hocsinh@eng10.vn',
          password: '123456',
          name: 'Nguyễn Minh Anh (Lớp 9A)',
          role: 'student',
          target_score: 9.0,
          current_streak: 2,
          longest_streak: 5,
          practice_dates: [d2Str, yStr],
        },
        {
          id: 'u-admin-demo',
          email: 'giaovien@eng10.vn',
          password: '123456',
          name: 'Cô Lan Anh (Quản trị)',
          role: 'admin',
          target_score: 10.0,
          current_streak: 3,
          longest_streak: 7,
          practice_dates: [d2Str, yStr, today],
        },
      ],
      groups: standardizedGroups,
      attempts: [],
      answer_logs: [],
    };

    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(dbPath, JSON.stringify(initialDb, null, 2), 'utf-8');
    return initialDb;
  }

  function saveDb(db: LocalDatabase) {
    fs.writeFileSync(dbPath, JSON.stringify(db, null, 2), 'utf-8');
  }

  return {
    name: 'eng10-local-api',
    configureServer(server) {
      loadOrSeedDb();

      server.middlewares.use(async (req, res, next) => {
        if (!req.url || !req.url.startsWith('/api/')) {
          return next();
        }

        const urlObj = new URL(req.url, 'http://localhost');
        const pathname = urlObj.pathname;
        const method = req.method || 'GET';

        try {
          const db = loadOrSeedDb();

          // --- AUTH ---
          if (pathname === '/api/auth/login' && method === 'POST') {
            const body = await readJsonBody(req);
            const email = String(body.email || '').trim().toLowerCase();
            const password = String(body.password || '');
            const user = db.users.find(
              (u) => u.email.toLowerCase() === email && u.password === password
            );
            if (!user) {
              return sendJson(res, 401, { error: 'Email hoặc mật khẩu chưa chính xác' });
            }
            return sendJson(res, 200, { user: sanitizeUser(user) });
          }

          if (pathname === '/api/auth/register' && method === 'POST') {
            const body = await readJsonBody(req);
            const email = String(body.email || '').trim().toLowerCase();
            const password = String(body.password || '').trim();
            const name = String(body.name || '').trim();
            if (!email || !password || !name) {
              return sendJson(res, 400, { error: 'Vui lòng điền đầy đủ họ tên, email và mật khẩu' });
            }
            if (db.users.some((u) => u.email.toLowerCase() === email)) {
              return sendJson(res, 409, { error: 'Email này đã được đăng ký' });
            }
            const newUser: StoredUser = {
              id: `u-${crypto.randomBytes(4).toString('hex')}`,
              email,
              password,
              name,
              role: 'student',
              target_score: Number(body.target_score) || 8.5,
              current_streak: 0,
              longest_streak: 0,
              practice_dates: [],
            };
            db.users.push(newUser);
            saveDb(db);
            return sendJson(res, 201, { user: sanitizeUser(newUser) });
          }

          if (pathname === '/api/auth/me' && method === 'GET') {
            const userId = urlObj.searchParams.get('userId');
            const user = db.users.find((u) => u.id === userId);
            if (!user) return sendJson(res, 404, { error: 'User not found' });
            return sendJson(res, 200, { user: sanitizeUser(user) });
          }

          // --- POOLS ---
          if (pathname === '/api/pools' && method === 'GET') {
            const pools = EXAM_BLUEPRINT_2025.map((slot) => {
              const items = db.groups.filter((g) => g.section_type === slot.section_type);
              const subCounts: Record<string, number> = {};
              items.forEach((g) => {
                if (g.sub_type) {
                  subCounts[g.sub_type] = (subCounts[g.sub_type] || 0) + 1;
                }
              });
              return {
                section_type: slot.section_type,
                part_number: slot.part_number,
                title_vi: slot.title_vi,
                short_label: slot.short_label,
                unit_label: slot.unit_label,
                blueprint_groups: slot.blueprint_groups,
                blueprint_questions: slot.blueprint_questions,
                group_count: items.length,
                question_count: items.reduce((s, g) => s + g.questions.length, 0),
                sub_counts: subCounts,
                groups: items,
              };
            });
            const totalGroups = db.groups.length;
            const totalQuestions = db.groups.reduce((s, g) => s + g.questions.length, 0);
            const sources = Array.from(new Set(db.groups.map((g) => g.source_exam)));
            return sendJson(res, 200, { pools, totalGroups, totalQuestions, sources });
          }

          // --- GENERATE RANDOM FULL EXAM ---
          if (pathname === '/api/exams/generate' && method === 'POST') {
            const body = await readJsonBody(req);
            const userId = String(body.userId || 'u-student-demo');
            const shuffleOptionsFlag = body.shuffleOptions !== false;
            const userLogs = db.answer_logs.filter((l) => l.user_id === userId);

            const { sections, totalQuestions } = buildRandomFullExamSections(
              db.groups,
              userLogs,
              shuffleOptionsFlag
            );

            const userAttemptsCount = db.attempts.filter((a) => a.user_id === userId).length;
            const attempt: ExamAttempt = {
              id: `att-${crypto.randomBytes(5).toString('hex')}`,
              user_id: userId,
              mode: 'random_full',
              title: `Đề ngẫu nhiên #${userAttemptsCount + 1}`,
              duration_minutes: 60,
              total_questions: totalQuestions,
              sections,
              answers: {},
              status: 'in_progress',
              correct_count: 0,
              score_10: 0,
              section_stats: {},
              time_spent_seconds: 0,
              started_at: new Date().toISOString(),
              submitted_at: null,
            };

            db.attempts.unshift(attempt);
            saveDb(db);
            return sendJson(res, 201, { attempt });
          }

          // --- GENERATE SECTION PRACTICE ---
          if (pathname === '/api/exams/practice-section' && method === 'POST') {
            const body = await readJsonBody(req);
            const userId = String(body.userId || 'u-student-demo');
            const sectionType = body.sectionType as SectionType;
            const slot = EXAM_BLUEPRINT_2025.find((b) => b.section_type === sectionType);
            if (!slot) {
              return sendJson(res, 400, { error: 'Dạng bài không hợp lệ' });
            }

            const candidates = db.groups.filter((g) => g.section_type === sectionType);
            const userLogs = db.answer_logs.filter((l) => l.user_id === userId);
            const pickCount =
              slot.blueprint_questions > 2 && slot.blueprint_groups === 1
                ? Math.min(2, candidates.length)
                : Math.min(Math.max(slot.blueprint_groups * 2, 6), candidates.length);
            const chosen = smartPickGroups(candidates, pickCount, userLogs);

            const { renderedGroups, nextQuestionNumber } = renderSectionGroups(
              sectionType,
              chosen,
              1,
              true
            );
            const totalQuestions = nextQuestionNumber - 1;

            const attempt: ExamAttempt = {
              id: `att-${crypto.randomBytes(5).toString('hex')}`,
              user_id: userId,
              mode: 'section_practice',
              title: `Luyện chuyên sâu: ${slot.title_vi}`,
              duration_minutes: Math.max(10, Math.ceil(totalQuestions * 1.5)),
              total_questions: totalQuestions,
              sections: [
                {
                  section_type: slot.section_type,
                  part_number: slot.part_number,
                  title_vi: slot.title_vi,
                  instruction_en: slot.instruction_en,
                  start_q: 1,
                  end_q: totalQuestions,
                  groups: renderedGroups,
                },
              ],
              answers: {},
              status: 'in_progress',
              correct_count: 0,
              score_10: 0,
              section_stats: {},
              time_spent_seconds: 0,
              started_at: new Date().toISOString(),
              submitted_at: null,
            };

            db.attempts.unshift(attempt);
            saveDb(db);
            return sendJson(res, 201, { attempt });
          }

          // --- GENERATE WRONG-QUESTIONS REVIEW ---
          if (pathname === '/api/exams/practice-wrong' && method === 'POST') {
            const body = await readJsonBody(req);
            const userId = String(body.userId || 'u-student-demo');
            const userLogs = db.answer_logs.filter((l) => l.user_id === userId);
            const { sections, totalQuestions } = buildWrongReviewSections(db.groups, userLogs, 10);

            if (totalQuestions === 0) {
              return sendJson(res, 400, {
                error: 'Hiện bạn chưa có câu làm sai nào cần ôn lại',
              });
            }

            const attempt: ExamAttempt = {
              id: `att-${crypto.randomBytes(5).toString('hex')}`,
              user_id: userId,
              mode: 'wrong_review',
              title: `Ôn câu từng sai (${totalQuestions} câu)`,
              duration_minutes: Math.max(10, Math.ceil(totalQuestions * 1.5)),
              total_questions: totalQuestions,
              sections,
              answers: {},
              status: 'in_progress',
              correct_count: 0,
              score_10: 0,
              section_stats: {},
              time_spent_seconds: 0,
              started_at: new Date().toISOString(),
              submitted_at: null,
            };

            db.attempts.unshift(attempt);
            saveDb(db);
            return sendJson(res, 201, { attempt });
          }

          // --- LIST ATTEMPTS + MASTERY + WRONG COUNT ---
          if (pathname === '/api/attempts' && method === 'GET') {
            const userId = urlObj.searchParams.get('userId') || '';
            const userAttempts = db.attempts.filter((a) => a.user_id === userId);

            const mastery: Record<string, { correct: number; total: number }> = {};
            for (const slot of EXAM_BLUEPRINT_2025) {
              mastery[slot.section_type] = { correct: 0, total: 0 };
            }
            const userLogs = db.answer_logs.filter((l) => l.user_id === userId);
            for (const log of userLogs) {
              if (mastery[log.section_type]) {
                mastery[log.section_type].total += 1;
                if (log.is_correct) mastery[log.section_type].correct += 1;
              }
            }

            const wrongGroupIds = getActiveWrongGroupIds(userLogs);
            const user = db.users.find((u) => u.id === userId);
            return sendJson(res, 200, {
              attempts: userAttempts,
              mastery,
              wrongGroupCount: wrongGroupIds.size,
              user: user ? sanitizeUser(user) : null,
            });
          }

          // --- GET SINGLE ATTEMPT ---
          const attemptMatch = pathname.match(/^\/api\/attempts\/([^/]+)$/);
          if (attemptMatch && method === 'GET') {
            const attempt = db.attempts.find((a) => a.id === attemptMatch[1]);
            if (!attempt) return sendJson(res, 404, { error: 'Không tìm thấy bài làm' });
            return sendJson(res, 200, { attempt });
          }

          // --- AUTO-SAVE DRAFT ANSWERS ---
          const draftMatch = pathname.match(/^\/api\/attempts\/([^/]+)\/answers$/);
          if (draftMatch && method === 'PATCH') {
            const attempt = db.attempts.find((a) => a.id === draftMatch[1]);
            if (!attempt) return sendJson(res, 404, { error: 'Không tìm thấy bài làm' });
            if (attempt.status === 'submitted') {
              return sendJson(res, 200, { attempt });
            }
            const body = await readJsonBody(req);
            if (body.answers && typeof body.answers === 'object') {
              attempt.answers = body.answers;
            }
            if (typeof body.time_spent_seconds === 'number') {
              attempt.time_spent_seconds = body.time_spent_seconds;
            }
            saveDb(db);
            return sendJson(res, 200, { saved_at: new Date().toISOString() });
          }

          // --- SUBMIT ATTEMPT ---
          const submitMatch = pathname.match(/^\/api\/attempts\/([^/]+)\/submit$/);
          if (submitMatch && method === 'POST') {
            const attempt = db.attempts.find((a) => a.id === submitMatch[1]);
            if (!attempt) return sendJson(res, 404, { error: 'Không tìm thấy bài làm' });

            const body = await readJsonBody(req);
            const answers = (body.answers || {}) as Record<string, OptionKey>;
            const timeSpent = Number(body.time_spent_seconds) || 0;

            const graded = gradeAttempt(attempt, answers, timeSpent);
            attempt.answers = answers;
            attempt.status = 'submitted';
            attempt.correct_count = graded.correctCount;
            attempt.score_10 = graded.score_10;
            attempt.section_stats = graded.sectionStats;
            attempt.time_spent_seconds = graded.time_spent_seconds;
            attempt.submitted_at = graded.submitted_at;

            for (const log of graded.newLogs) {
              db.answer_logs.push({
                user_id: log.user_id,
                group_id: log.group_id,
                question_id: log.question_id,
                section_type: log.section_type,
                is_correct: log.is_correct,
                answered_at: log.answered_at,
              });
            }

            const user = db.users.find((u) => u.id === attempt.user_id);
            if (user) {
              const today = getTodayISO();
              if (!user.practice_dates.includes(today)) {
                user.practice_dates.push(today);
              }
              const s = computeStreak(user.practice_dates);
              user.current_streak = s.current;
              user.longest_streak = Math.max(user.longest_streak || 0, s.longest);
            }

            saveDb(db);
            return sendJson(res, 200, {
              attempt,
              user: user ? sanitizeUser(user) : null,
            });
          }

          // --- ADMIN UPLOAD SIGN / NOTICE IMAGE ---
          if (pathname === '/api/admin/upload-media' && method === 'POST') {
            const body = await readJsonBody(req);
            const rawName = String(body.fileName || 'sign.jpg');
            const dataUrl = String(body.dataUrl || '');
            const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/i);
            if (!m) {
              return sendJson(res, 400, {
                error: 'File ảnh không hợp lệ (chỉ hỗ trợ PNG, JPG, WEBP)',
              });
            }
            const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
            const safeBase = rawName
              .replace(/\.[^.]+$/, '')
              .toLowerCase()
              .replace(/[^a-z0-9-_]+/g, '-')
              .replace(/^-+|-+$/g, '')
              .slice(0, 48) || 'media';
            const finalName = `${safeBase}-${Date.now().toString(36)}.${ext}`;
            fs.mkdirSync(publicMediaDir, { recursive: true });
            fs.writeFileSync(path.join(publicMediaDir, finalName), Buffer.from(m[2], 'base64'));
            return sendJson(res, 200, { url: `/exam-media/${finalName}`, fileName: finalName });
          }

          // --- ADMIN IMPORT STANDARDIZED JSON ---
          if (pathname === '/api/admin/import' && method === 'POST') {
            const body = await readJsonBody(req);
            const pkg = body as StandardizedExamPackage;

            if (!pkg || !Array.isArray(pkg.groups) || pkg.groups.length === 0) {
              return sendJson(res, 400, {
                error: 'File JSON không hợp lệ: cần có mảng "groups" chứa ít nhất 1 nhóm câu hỏi',
              });
            }

            const errors: string[] = [];
            const validGroups: QuestionGroup[] = [];

            pkg.groups.forEach((g, idx) => {
              if (!g.id || !g.section_type || !VALID_SECTIONS.has(g.section_type)) {
                errors.push(`Group #${idx + 1}: thiếu "id" hoặc "section_type" không thuộc 11 dạng chuẩn`);
                return;
              }
              if (!Array.isArray(g.questions) || g.questions.length === 0) {
                errors.push(`Group "${g.id}": thiếu mảng "questions"`);
                return;
              }
              for (const q of g.questions) {
                if (!OPTION_KEYS.includes(q.correct_answer)) {
                  errors.push(`Group "${g.id}" câu "${q.id}": correct_answer phải là A/B/C/D`);
                  return;
                }
                const opts = g.section_type === 'removed_phrases' ? g.shared_options : q.options;
                if (!opts || !opts.A || !opts.B || !opts.C || !opts.D) {
                  errors.push(`Group "${g.id}" câu "${q.id}": thiếu đủ 4 lựa chọn A, B, C, D`);
                  return;
                }
              }
              validGroups.push({
                ...g,
                source_exam: g.source_exam || pkg.exam_title || pkg.exam_code || 'Uploaded Pack',
              });
            });

            if (errors.length > 0) {
              return sendJson(res, 400, { error: 'Dữ liệu chưa đạt chuẩn schema', details: errors });
            }

            let added = 0;
            let updated = 0;
            for (const vg of validGroups) {
              const existingIdx = db.groups.findIndex((x) => x.id === vg.id);
              if (existingIdx >= 0) {
                db.groups[existingIdx] = vg;
                updated++;
              } else {
                db.groups.push(vg);
                added++;
              }
            }

            saveDb(db);
            return sendJson(res, 200, {
              message: `Đã nạp ${added} nhóm mới và cập nhật ${updated} nhóm vào kho dạng bài`,
              added,
              updated,
              totalQuestionsAdded: validGroups.reduce((s, g) => s + g.questions.length, 0),
            });
          }

          // --- ADMIN DELETE GROUP ---
          const delMatch = pathname.match(/^\/api\/admin\/groups\/([^/]+)$/);
          if (delMatch && method === 'DELETE') {
            const gid = decodeURIComponent(delMatch[1]);
            const before = db.groups.length;
            db.groups = db.groups.filter((g) => g.id !== gid);
            if (db.groups.length === before) {
              return sendJson(res, 404, { error: 'Không tìm thấy nhóm câu hỏi' });
            }
            saveDb(db);
            return sendJson(res, 200, { deleted: gid });
          }

          // --- SAMPLE STANDARDIZED JSON ---
          if (pathname === '/api/sample-upload' && method === 'GET') {
            return sendJson(res, 200, createSampleUploadPack());
          }

          return sendJson(res, 404, { error: 'API route not found' });
        } catch (err: any) {
          console.error('[Eng10 API Error]', err);
          return sendJson(res, 500, { error: err?.message || 'Internal Server Error' });
        }
      });
    },
  };
}
