export type SectionType =
  | 'pronunciation'
  | 'stress'
  | 'language_focus'
  | 'short_cloze'
  | 'ordering_pair'
  | 'long_cloze'
  | 'sentence_transform'
  | 'sentence_building'
  | 'sign_notice'
  | 'reading_comp'
  | 'removed_phrases';

export type OptionKey = 'A' | 'B' | 'C' | 'D';

export interface NoticeBox {
  title: string;
  body: string;
}

export interface QuestionItem {
  id: string;
  order_in_group: number;
  prompt: string;
  options: Record<OptionKey, string> | null;
  correct_answer: OptionKey;
  explanation: string;
  shuffle_options: boolean;
}

export interface QuestionGroup {
  id: string;
  section_type: SectionType;
  sub_type: string | null;
  source_exam: string;
  media_url: string | null;
  notice_box: NoticeBox | null;
  passage_html: string | null;
  passage_title: string | null;
  passage_genre: string | null;
  shared_options: Record<OptionKey, string> | null;
  questions: QuestionItem[];
}

export interface StandardizedExamPackage {
  schema_version: string;
  exam_code: string;
  exam_title: string;
  source_file?: string;
  groups: QuestionGroup[];
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  role: 'student' | 'admin';
  target_score: number;
  current_streak: number;
  longest_streak: number;
  practice_dates: string[];
}

export interface RenderedQuestion {
  question_number: number;
  question_id: string;
  group_id: string;
  section_type: SectionType;
  order_in_group: number;
  prompt: string;
  options: Record<OptionKey, string> | null;
  correct_answer: OptionKey;
  explanation: string;
}

export interface RenderedSectionBlock {
  section_type: SectionType;
  part_number: number;
  title_vi: string;
  instruction_en: string;
  start_q: number;
  end_q: number;
  groups: Array<{
    group_id: string;
    source_exam: string;
    sub_type: string | null;
    media_url: string | null;
    notice_box: NoticeBox | null;
    passage_html: string | null;
    passage_title: string | null;
    passage_genre: string | null;
    shared_options: Record<OptionKey, string> | null;
    questions: RenderedQuestion[];
  }>;
}

export interface SectionStat {
  section_type: SectionType;
  correct: number;
  total: number;
}

export interface ExamAttempt {
  id: string;
  user_id: string;
  mode: 'random_full' | 'section_practice' | 'wrong_review';
  title: string;
  duration_minutes: number;
  total_questions: number;
  sections: RenderedSectionBlock[];
  answers: Record<string, OptionKey>;
  status: 'in_progress' | 'submitted';
  correct_count: number;
  score_10: number;
  section_stats: Record<string, SectionStat>;
  time_spent_seconds: number;
  started_at: string;
  submitted_at: string | null;
}

export interface PoolSummary {
  section_type: SectionType;
  part_number: number;
  title_vi: string;
  short_label: string;
  unit_label: string;
  blueprint_groups: number;
  blueprint_questions: number;
  group_count: number;
  question_count: number;
  sub_counts: Record<string, number>;
  groups: QuestionGroup[];
}
