import { EXAM_BLUEPRINT_2025 } from '../config/blueprint';
import {
  buildRandomFullExamSections,
  buildWrongReviewSections,
  computeStreak,
  getActiveWrongGroupIds,
  getTodayISO,
  gradeAttempt,
  renderSectionGroups,
  smartPickGroups,
  type SimpleAnswerLog,
} from '../lib/examEngine';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type {
  ExamAttempt,
  OptionKey,
  PoolSummary,
  QuestionGroup,
  SectionType,
  StandardizedExamPackage,
  UserProfile,
} from '../types/exam';

const STORAGE_USER_KEY = 'eng10_user_id';

async function localRequest<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(data.error || 'Có lỗi xảy ra khi kết nối máy chủ');
    err.details = data.details;
    throw err;
  }
  return data as T;
}

// ============================================================================
// SUPABASE CLOUD HELPERS
// ============================================================================
function mapSupabaseProfile(row: any): UserProfile {
  const dates: string[] = Array.isArray(row.practice_dates) ? row.practice_dates : [];
  const streak = computeStreak(dates);
  return {
    id: row.id,
    email: row.email || '',
    name: row.full_name || row.email || 'Học sinh',
    role: row.role === 'admin' ? 'admin' : 'student',
    target_score: Number(row.target_score) || 8.5,
    current_streak: streak.current,
    longest_streak: Math.max(Number(row.longest_streak) || 0, streak.longest),
    practice_dates: dates,
  };
}

async function fetchSupabaseGroups(): Promise<QuestionGroup[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('question_groups')
    .select('*, questions(*)')
    .eq('is_published', true)
    .order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  return (data || []).map((g: any) => ({
    id: g.id,
    section_type: g.section_type,
    sub_type: g.sub_type,
    source_exam: g.source_exam,
    media_url: g.media_url,
    notice_box: g.notice_box,
    passage_html: g.passage_html,
    passage_title: g.passage_title,
    passage_genre: g.passage_genre,
    shared_options: g.shared_options,
    questions: (g.questions || []).sort((a: any, b: any) => a.order_in_group - b.order_in_group),
  }));
}

async function fetchSupabaseAnswerLogs(userId: string): Promise<SimpleAnswerLog[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('attempt_answers')
    .select('group_id, question_id, section_type, is_correct, answered_at')
    .eq('user_id', userId);
  if (error) throw new Error(error.message);
  return (data || []) as SimpleAnswerLog[];
}

function makeAttemptId(): string {
  return `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

// ============================================================================
// UNIFIED DUAL-MODE API CLIENT (Supabase Cloud ↔ Local Vite API)
// ============================================================================
export const api = {
  isCloudMode: isSupabaseConfigured,

  async restoreSession(): Promise<UserProfile | null> {
    if (isSupabaseConfigured && supabase) {
      const { data } = await supabase.auth.getUser();
      if (!data.user) return null;
      const { data: profile } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', data.user.id)
        .single();
      if (profile) return mapSupabaseProfile(profile);
      return {
        id: data.user.id,
        email: data.user.email || '',
        name: data.user.user_metadata?.full_name || data.user.email || 'Học sinh',
        role: 'student',
        target_score: 8.5,
        current_streak: 0,
        longest_streak: 0,
        practice_dates: [],
      };
    }

    const savedId = localStorage.getItem(STORAGE_USER_KEY);
    if (!savedId) return null;
    try {
      const res = await localRequest<{ user: UserProfile }>(
        `/api/auth/me?userId=${encodeURIComponent(savedId)}`
      );
      return res.user;
    } catch {
      localStorage.removeItem(STORAGE_USER_KEY);
      return null;
    }
  },

  async login(email: string, password: string): Promise<{ user: UserProfile }> {
    if (isSupabaseConfigured && supabase) {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error || !data.user) {
        throw new Error(error?.message || 'Email hoặc mật khẩu chưa chính xác');
      }
      const { data: profile } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', data.user.id)
        .single();
      return {
        user: profile
          ? mapSupabaseProfile(profile)
          : {
              id: data.user.id,
              email: data.user.email || email,
              name: data.user.user_metadata?.full_name || email,
              role: 'student',
              target_score: 8.5,
              current_streak: 0,
              longest_streak: 0,
              practice_dates: [],
            },
      };
    }

    const res = await localRequest<{ user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    localStorage.setItem(STORAGE_USER_KEY, res.user.id);
    return res;
  },

  async loginWithGoogle(): Promise<void> {
    if (!isSupabaseConfigured || !supabase) {
      throw new Error(
        'Đăng nhập Google cần cấu hình VITE_SUPABASE_URL và VITE_SUPABASE_ANON_KEY trong file .env'
      );
    }
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin },
    });
    if (error) throw new Error(error.message);
  },

  async register(payload: {
    name: string;
    email: string;
    password: string;
    target_score: number;
  }): Promise<{ user: UserProfile }> {
    if (isSupabaseConfigured && supabase) {
      const { data, error } = await supabase.auth.signUp({
        email: payload.email,
        password: payload.password,
        options: {
          data: { full_name: payload.name, target_score: payload.target_score },
        },
      });
      if (error || !data.user) {
        throw new Error(error?.message || 'Đăng ký tài khoản thất bại');
      }
      return {
        user: {
          id: data.user.id,
          email: payload.email,
          name: payload.name,
          role: 'student',
          target_score: payload.target_score,
          current_streak: 0,
          longest_streak: 0,
          practice_dates: [],
        },
      };
    }

    const res = await localRequest<{ user: UserProfile }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    localStorage.setItem(STORAGE_USER_KEY, res.user.id);
    return res;
  },

  async logout(): Promise<void> {
    if (isSupabaseConfigured && supabase) {
      await supabase.auth.signOut();
    }
    localStorage.removeItem(STORAGE_USER_KEY);
  },

  async getPools(): Promise<{
    pools: PoolSummary[];
    totalGroups: number;
    totalQuestions: number;
    sources: string[];
  }> {
    if (isSupabaseConfigured && supabase) {
      const groups = await fetchSupabaseGroups();
      const pools = EXAM_BLUEPRINT_2025.map((slot) => {
        const items = groups.filter((g) => g.section_type === slot.section_type);
        const subCounts: Record<string, number> = {};
        items.forEach((g) => {
          if (g.sub_type) subCounts[g.sub_type] = (subCounts[g.sub_type] || 0) + 1;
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
      return {
        pools,
        totalGroups: groups.length,
        totalQuestions: groups.reduce((s, g) => s + g.questions.length, 0),
        sources: Array.from(new Set(groups.map((g) => g.source_exam))),
      };
    }

    return localRequest('/api/pools');
  },

  async generateRandomExam(userId: string, shuffleOptions = true): Promise<{ attempt: ExamAttempt }> {
    if (isSupabaseConfigured && supabase) {
      const [groups, logs, countRes] = await Promise.all([
        fetchSupabaseGroups(),
        fetchSupabaseAnswerLogs(userId),
        supabase.from('exam_attempts').select('id', { count: 'exact', head: true }).eq('user_id', userId),
      ]);
      const { sections, totalQuestions } = buildRandomFullExamSections(groups, logs, shuffleOptions);
      const attempt: ExamAttempt = {
        id: makeAttemptId(),
        user_id: userId,
        mode: 'random_full',
        title: `Đề ngẫu nhiên #${(countRes.count || 0) + 1}`,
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
      const { error } = await supabase.from('exam_attempts').insert(attempt);
      if (error) throw new Error(error.message);
      return { attempt };
    }

    return localRequest('/api/exams/generate', {
      method: 'POST',
      body: JSON.stringify({ userId, shuffleOptions }),
    });
  },

  async generateSectionPractice(
    userId: string,
    sectionType: SectionType
  ): Promise<{ attempt: ExamAttempt }> {
    if (isSupabaseConfigured && supabase) {
      const slot = EXAM_BLUEPRINT_2025.find((b) => b.section_type === sectionType);
      if (!slot) throw new Error('Dạng bài không hợp lệ');
      const [groups, logs] = await Promise.all([
        fetchSupabaseGroups(),
        fetchSupabaseAnswerLogs(userId),
      ]);
      const candidates = groups.filter((g) => g.section_type === sectionType);
      const pickCount =
        slot.blueprint_questions > 2 && slot.blueprint_groups === 1
          ? Math.min(2, candidates.length)
          : Math.min(Math.max(slot.blueprint_groups * 2, 6), candidates.length);
      const chosen = smartPickGroups(candidates, pickCount, logs);
      const { renderedGroups, nextQuestionNumber } = renderSectionGroups(sectionType, chosen, 1, true);
      const totalQuestions = nextQuestionNumber - 1;
      const attempt: ExamAttempt = {
        id: makeAttemptId(),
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
      const { error } = await supabase.from('exam_attempts').insert(attempt);
      if (error) throw new Error(error.message);
      return { attempt };
    }

    return localRequest('/api/exams/practice-section', {
      method: 'POST',
      body: JSON.stringify({ userId, sectionType }),
    });
  },

  async generateWrongReview(userId: string): Promise<{ attempt: ExamAttempt }> {
    if (isSupabaseConfigured && supabase) {
      const [groups, logs] = await Promise.all([
        fetchSupabaseGroups(),
        fetchSupabaseAnswerLogs(userId),
      ]);
      const { sections, totalQuestions } = buildWrongReviewSections(groups, logs, 10);
      if (totalQuestions === 0) {
        throw new Error('Hiện bạn chưa có câu làm sai nào cần ôn lại');
      }
      const attempt: ExamAttempt = {
        id: makeAttemptId(),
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
      const { error } = await supabase.from('exam_attempts').insert(attempt);
      if (error) throw new Error(error.message);
      return { attempt };
    }

    return localRequest('/api/exams/practice-wrong', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
  },

  async getAttempts(userId: string): Promise<{
    attempts: ExamAttempt[];
    mastery: Record<string, { correct: number; total: number }>;
    wrongGroupCount: number;
    user: UserProfile | null;
  }> {
    if (isSupabaseConfigured && supabase) {
      const [attRes, logs, profRes] = await Promise.all([
        supabase
          .from('exam_attempts')
          .select('*')
          .eq('user_id', userId)
          .order('started_at', { ascending: false }),
        fetchSupabaseAnswerLogs(userId),
        supabase.from('profiles').select('*').eq('id', userId).single(),
      ]);
      if (attRes.error) throw new Error(attRes.error.message);

      const mastery: Record<string, { correct: number; total: number }> = {};
      for (const slot of EXAM_BLUEPRINT_2025) {
        mastery[slot.section_type] = { correct: 0, total: 0 };
      }
      for (const log of logs) {
        if (mastery[log.section_type]) {
          mastery[log.section_type].total += 1;
          if (log.is_correct) mastery[log.section_type].correct += 1;
        }
      }
      const wrongGroupIds = getActiveWrongGroupIds(logs);
      return {
        attempts: (attRes.data || []) as ExamAttempt[],
        mastery,
        wrongGroupCount: wrongGroupIds.size,
        user: profRes.data ? mapSupabaseProfile(profRes.data) : null,
      };
    }

    return localRequest(`/api/attempts?userId=${encodeURIComponent(userId)}`);
  },

  async getAttempt(attemptId: string): Promise<{ attempt: ExamAttempt }> {
    if (isSupabaseConfigured && supabase) {
      const { data, error } = await supabase
        .from('exam_attempts')
        .select('*')
        .eq('id', attemptId)
        .single();
      if (error || !data) throw new Error(error?.message || 'Không tìm thấy bài làm');
      return { attempt: data as ExamAttempt };
    }

    return localRequest(`/api/attempts/${encodeURIComponent(attemptId)}`);
  },

  async saveAttemptDraft(
    attemptId: string,
    answers: Record<string, OptionKey>,
    time_spent_seconds: number
  ): Promise<{ saved_at: string }> {
    if (isSupabaseConfigured && supabase) {
      const { error } = await supabase
        .from('exam_attempts')
        .update({ answers, time_spent_seconds })
        .eq('id', attemptId)
        .eq('status', 'in_progress');
      if (error) throw new Error(error.message);
      return { saved_at: new Date().toISOString() };
    }

    return localRequest(`/api/attempts/${encodeURIComponent(attemptId)}/answers`, {
      method: 'PATCH',
      body: JSON.stringify({ answers, time_spent_seconds }),
    });
  },

  async submitAttempt(
    attemptId: string,
    answers: Record<string, OptionKey>,
    time_spent_seconds: number
  ): Promise<{ attempt: ExamAttempt; user: UserProfile | null }> {
    if (isSupabaseConfigured && supabase) {
      const { attempt } = await this.getAttempt(attemptId);
      const graded = gradeAttempt(attempt, answers, time_spent_seconds);
      const updatedAttempt: ExamAttempt = {
        ...attempt,
        answers,
        status: 'submitted',
        correct_count: graded.correctCount,
        score_10: graded.score_10,
        section_stats: graded.sectionStats,
        time_spent_seconds: graded.time_spent_seconds,
        submitted_at: graded.submitted_at,
      };

      const { error: updErr } = await supabase
        .from('exam_attempts')
        .update({
          answers,
          status: 'submitted',
          correct_count: graded.correctCount,
          score_10: graded.score_10,
          section_stats: graded.sectionStats,
          time_spent_seconds: graded.time_spent_seconds,
          submitted_at: graded.submitted_at,
        })
        .eq('id', attemptId);
      if (updErr) throw new Error(updErr.message);

      if (graded.newLogs.length > 0) {
        const { error: logErr } = await supabase.from('attempt_answers').insert(graded.newLogs);
        if (logErr) console.error('Insert attempt_answers error:', logErr);
      }

      // Update profile streak
      const { data: prof } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', attempt.user_id)
        .single();
      let updatedUser: UserProfile | null = null;
      if (prof) {
        const dates: string[] = Array.isArray(prof.practice_dates) ? [...prof.practice_dates] : [];
        const today = getTodayISO();
        if (!dates.includes(today)) dates.push(today);
        const s = computeStreak(dates);
        const longest = Math.max(Number(prof.longest_streak) || 0, s.longest);
        await supabase
          .from('profiles')
          .update({
            practice_dates: dates,
            current_streak: s.current,
            longest_streak: longest,
          })
          .eq('id', attempt.user_id);
        updatedUser = mapSupabaseProfile({
          ...prof,
          practice_dates: dates,
          current_streak: s.current,
          longest_streak: longest,
        });
      }

      return { attempt: updatedAttempt, user: updatedUser };
    }

    return localRequest(`/api/attempts/${encodeURIComponent(attemptId)}/submit`, {
      method: 'POST',
      body: JSON.stringify({ answers, time_spent_seconds }),
    });
  },

  async importStandardizedExam(pkg: StandardizedExamPackage): Promise<{
    message: string;
    added: number;
    updated: number;
    totalQuestionsAdded: number;
  }> {
    if (isSupabaseConfigured && supabase) {
      const groupRows = pkg.groups.map((g) => ({
        id: g.id,
        section_type: g.section_type,
        sub_type: g.sub_type,
        source_exam: g.source_exam || pkg.exam_title || pkg.exam_code || 'Uploaded Pack',
        passage_title: g.passage_title,
        passage_genre: g.passage_genre,
        passage_html: g.passage_html,
        media_url: g.media_url,
        notice_box: g.notice_box,
        shared_options: g.shared_options,
        is_published: true,
      }));
      const { error: gErr } = await supabase
        .from('question_groups')
        .upsert(groupRows, { onConflict: 'id' });
      if (gErr) throw new Error(gErr.message);

      const questionRows = pkg.groups.flatMap((g) =>
        g.questions.map((q) => ({
          id: q.id,
          group_id: g.id,
          order_in_group: q.order_in_group,
          prompt: q.prompt,
          options: q.options,
          correct_answer: q.correct_answer,
          explanation: q.explanation,
          shuffle_options: q.shuffle_options !== false,
        }))
      );
      const { error: qErr } = await supabase
        .from('questions')
        .upsert(questionRows, { onConflict: 'id' });
      if (qErr) throw new Error(qErr.message);

      return {
        message: `Đã nạp ${groupRows.length} nhóm lên Supabase`,
        added: groupRows.length,
        updated: 0,
        totalQuestionsAdded: questionRows.length,
      };
    }

    return localRequest('/api/admin/import', {
      method: 'POST',
      body: JSON.stringify(pkg),
    });
  },

  async deleteGroup(groupId: string): Promise<{ deleted: string }> {
    if (isSupabaseConfigured && supabase) {
      const { error } = await supabase.from('question_groups').delete().eq('id', groupId);
      if (error) throw new Error(error.message);
      return { deleted: groupId };
    }

    return localRequest(`/api/admin/groups/${encodeURIComponent(groupId)}`, {
      method: 'DELETE',
    });
  },

  async uploadMediaImage(file: File): Promise<{ url: string; fileName: string }> {
    if (isSupabaseConfigured && supabase) {
      const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg';
      const safeBase =
        file.name
          .replace(/\.[^.]+$/, '')
          .toLowerCase()
          .replace(/[^a-z0-9-_]+/g, '-')
          .slice(0, 48) || 'media';
      const fileName = `${safeBase}-${Date.now().toString(36)}.${ext}`;
      const { error } = await supabase.storage.from('exam-media').upload(fileName, file, {
        cacheControl: '3600',
        upsert: false,
      });
      if (error) throw new Error(error.message);
      const { data } = supabase.storage.from('exam-media').getPublicUrl(fileName);
      return { url: data.publicUrl, fileName };
    }

    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Không đọc được file ảnh'));
      reader.readAsDataURL(file);
    });
    return localRequest('/api/admin/upload-media', {
      method: 'POST',
      body: JSON.stringify({ fileName: file.name, dataUrl }),
    });
  },

  async getSampleUpload(): Promise<StandardizedExamPackage> {
    if (isSupabaseConfigured) {
      return {
        schema_version: '1.0',
        exam_code: 'SAMPLE-EXTRA',
        exam_title: 'Gói câu hỏi mở rộng (Mẫu)',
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
                prompt:
                  'Choose the word whose underlined part differs from the other three in pronunciation.',
                options: {
                  A: 'sust<u>ai</u>n',
                  B: 'maint<u>ai</u>n',
                  C: 'cert<u>ai</u>n',
                  D: 'merm<u>ai</u>d',
                },
                correct_answer: 'C',
                explanation: "'ai' trong 'certain' phát âm là /ə/, các từ còn lại là /eɪ/.",
                shuffle_options: true,
              },
            ],
          },
        ],
      };
    }
    return localRequest('/api/sample-upload');
  },
};
