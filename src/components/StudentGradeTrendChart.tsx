import React, { useMemo, useState } from 'react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BookOpen, FileCheck2, TrendingUp } from 'lucide-react';
import {
  BroadsheetEntry,
  computeGrade,
  ExamAttempt,
  getAssessmentTypeLabel,
  getExamMaxMarks,
  getGradeRemark,
  LetterGrade,
  roundScore,
} from '../types';

export interface SubjectGradePoint {
  key: string;
  subject: string;
  shortSubject: string;
  classId: string;
  term: string;
  examTitle: string;
  examScore: number;
  testScore: number;
  totalScore: number;
  grade: LetterGrade;
  examPct: number;
  testPct: number;
  examShareOfEarned: number;
  testShareOfEarned: number;
  examRecordedAuto: boolean;
  testRemarks: string;
  testGradedByAi: boolean;
  timestampMs: number;
  attempt?: ExamAttempt;
}

interface StudentGradeTrendChartProps {
  attempts: ExamAttempt[];
  broadsheets: BroadsheetEntry[];
  loading?: boolean;
  onOpenAttemptSlip?: (attempt: ExamAttempt) => void;
  onNavigateToExams?: () => void;
}

type ChartViewMode = 'stacked' | 'normalized';
type SortMode = 'chronological' | 'score_desc' | 'subject_az';

function toMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'object' && ts !== null && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  if (typeof ts === 'object' && ts !== null && 'seconds' in ts && typeof (ts as { seconds: number }).seconds === 'number') {
    return (ts as { seconds: number }).seconds * 1000;
  }
  return 0;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: SubjectGradePoint }>;
  viewMode: ChartViewMode;
}

const GradeTrendTooltip: React.FC<CustomTooltipProps> = ({ active, payload, viewMode }) => {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0].payload;

  return (
    <div className="bg-white border border-slate-200 rounded-lg shadow-sm p-3.5 text-xs min-w-[230px] max-w-[280px]">
      <div className="flex items-baseline justify-between gap-3 pb-2 mb-2 border-b border-slate-100">
        <div>
          <p className="font-semibold text-slate-900">{point.subject}</p>
          <p className="text-[11px] text-slate-500">
            {point.classId} · {point.term}
          </p>
        </div>
        <span className="font-mono font-bold text-blue-700 shrink-0">
          {point.grade} ({getGradeRemark(point.grade)})
        </span>
      </div>

      <div className="space-y-1.5 tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-slate-600">
            <span className="w-2.5 h-2.5 rounded-xs bg-blue-700 inline-block shrink-0" />
            CBT Exam (70% max)
          </span>
          <span className="font-mono font-semibold text-slate-900">
            {point.examScore.toFixed(1)} / 70
            <span className="text-slate-400 font-normal ml-1">({point.examPct.toFixed(0)}%)</span>
          </span>
        </div>

        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-slate-600">
            <span className="w-2.5 h-2.5 rounded-xs bg-teal-600 inline-block shrink-0" />
            CA Test (30% max)
          </span>
          <span className="font-mono font-semibold text-slate-900">
            {point.testScore.toFixed(1)} / 30
            <span className="text-slate-400 font-normal ml-1">({point.testPct.toFixed(0)}%)</span>
          </span>
        </div>

        <div className="pt-1.5 mt-1.5 border-t border-slate-100 flex items-center justify-between gap-4">
          <span className="font-semibold text-slate-900">Combined Total</span>
          <span className="font-mono font-bold text-slate-900">
            {point.totalScore.toFixed(1)} / 100
          </span>
        </div>

        {point.totalScore > 0 && (
          <p className="text-[11px] text-slate-500 pt-0.5">
            {viewMode === 'stacked'
              ? `Contribution split: ${point.examShareOfEarned}% Exam · ${point.testShareOfEarned}% Test`
              : `Mastery: ${point.examPct.toFixed(1)}% Exam · ${point.testPct.toFixed(1)}% Test`}
          </p>
        )}

        {point.testRemarks && (
          <p className="text-[11px] text-slate-600 pt-1 border-t border-slate-100 leading-snug">
            Remark: {point.testRemarks}
          </p>
        )}
      </div>
    </div>
  );
};

export const StudentGradeTrendChart: React.FC<StudentGradeTrendChartProps> = ({
  attempts,
  broadsheets,
  loading = false,
  onOpenAttemptSlip,
  onNavigateToExams,
}) => {
  const [viewMode, setViewMode] = useState<ChartViewMode>('stacked');
  const [sortMode, setSortMode] = useState<SortMode>('chronological');

  const subjectPoints = useMemo<SubjectGradePoint[]>(() => {
    const map = new Map<string, SubjectGradePoint>();

    for (const bs of broadsheets) {
      const key = `${bs.classId}_${bs.subject}`;
      const examScore = roundScore(bs.examScore || 0);
      const testScore = roundScore(bs.testScore || 0);
      const totalScore = roundScore(examScore + testScore);
      const examPct = roundScore((examScore / 70) * 100);
      const testPct = roundScore((testScore / 30) * 100);
      const examShareOfEarned = totalScore > 0 ? Math.round((examScore / totalScore) * 100) : 70;
      const testShareOfEarned = totalScore > 0 ? 100 - examShareOfEarned : 30;
      const subjectLabel = bs.subject || 'Subject';

      map.set(key, {
        key,
        subject: subjectLabel,
        shortSubject: subjectLabel.length > 13 ? `${subjectLabel.slice(0, 12)}…` : subjectLabel,
        classId: bs.classId,
        term: bs.term || 'First Term 2026',
        examTitle: '',
        examScore,
        testScore,
        totalScore,
        grade: computeGrade(totalScore),
        examPct,
        testPct,
        examShareOfEarned,
        testShareOfEarned,
        examRecordedAuto: Boolean(bs.examRecordedAuto),
        testRemarks: bs.testRemarks || '',
        testGradedByAi: Boolean(bs.testGradedByAi),
        timestampMs: toMillis(bs.updatedAt) || toMillis(bs.createdAt),
      });
    }

    for (const att of attempts) {
      if (att.assessmentType && att.assessmentType !== 'termly_exam') {
        continue;
      }
      const key = `${att.classId}_${att.subject}`;
      const existing = map.get(key);
      const attTime = toMillis(att.submittedAt);

      if (existing) {
        const effectiveExam = existing.examRecordedAuto
          ? existing.examScore
          : roundScore(Math.max(existing.examScore, att.examScore));
        const totalScore = roundScore(effectiveExam + existing.testScore);
        const examPct = roundScore((effectiveExam / 70) * 100);
        const examShareOfEarned =
          totalScore > 0 ? Math.round((effectiveExam / totalScore) * 100) : 70;

        map.set(key, {
          ...existing,
          examTitle: att.examTitle,
          examScore: effectiveExam,
          totalScore,
          grade: computeGrade(totalScore),
          examPct,
          examShareOfEarned,
          testShareOfEarned: totalScore > 0 ? 100 - examShareOfEarned : 30,
          examRecordedAuto: true,
          timestampMs: attTime || existing.timestampMs,
          attempt: att,
        });
      } else {
        const examScore = roundScore(att.examScore);
        const examPct = roundScore((examScore / 70) * 100);
        const subjectLabel = att.subject || 'Subject';

        map.set(key, {
          key,
          subject: subjectLabel,
          shortSubject: subjectLabel.length > 13 ? `${subjectLabel.slice(0, 12)}…` : subjectLabel,
          classId: att.classId,
          term: att.term || 'First Term 2026',
          examTitle: att.examTitle,
          examScore,
          testScore: 0,
          totalScore: examScore,
          grade: computeGrade(examScore),
          examPct,
          testPct: 0,
          examShareOfEarned: examScore > 0 ? 100 : 70,
          testShareOfEarned: examScore > 0 ? 0 : 30,
          examRecordedAuto: true,
          testRemarks: '',
          testGradedByAi: false,
          timestampMs: attTime,
          attempt: att,
        });
      }
    }

    const list = Array.from(map.values());
    if (sortMode === 'score_desc') {
      return list.sort((a, b) => b.totalScore - a.totalScore || a.subject.localeCompare(b.subject));
    }
    if (sortMode === 'subject_az') {
      return list.sort((a, b) => a.subject.localeCompare(b.subject));
    }
    return list.sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0) || a.subject.localeCompare(b.subject));
  }, [attempts, broadsheets, sortMode]);

  const continuousAssessments = useMemo(() => {
    return attempts
      .filter(
        (a) =>
          a.assessmentType === 'weekly_assignment' ||
          a.assessmentType === 'monthly_assessment'
      )
      .sort((a, b) => toMillis(b.submittedAt) - toMillis(a.submittedAt));
  }, [attempts]);

  const summary = useMemo(() => {
    if (subjectPoints.length === 0) {
      return {
        avgTotal: 0,
        avgExam: 0,
        avgTest: 0,
        avgExamPct: 0,
        avgTestPct: 0,
        overallGrade: 'F' as LetterGrade,
        topSubject: null as SubjectGradePoint | null,
      };
    }
    const count = subjectPoints.length;
    const sumTotal = subjectPoints.reduce((acc, p) => acc + p.totalScore, 0);
    const sumExam = subjectPoints.reduce((acc, p) => acc + p.examScore, 0);
    const sumTest = subjectPoints.reduce((acc, p) => acc + p.testScore, 0);

    const avgTotal = roundScore(sumTotal / count);
    const avgExam = roundScore(sumExam / count);
    const avgTest = roundScore(sumTest / count);
    const topSubject = [...subjectPoints].sort((a, b) => b.totalScore - a.totalScore)[0] || null;

    return {
      avgTotal,
      avgExam,
      avgTest,
      avgExamPct: Math.round((avgExam / 70) * 100),
      avgTestPct: Math.round((avgTest / 30) * 100),
      overallGrade: computeGrade(avgTotal),
      topSubject,
    };
  }, [subjectPoints]);

  if (loading) {
    return (
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="h-5 w-56 bg-slate-100 rounded animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 bg-slate-50 border border-slate-100 rounded-lg animate-pulse" />
          ))}
        </div>
        <div className="h-72 bg-slate-50 border border-slate-100 rounded-lg animate-pulse" />
      </section>
    );
  }

  if (subjectPoints.length === 0 && continuousAssessments.length === 0) {
    return (
      <section className="no-print bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
        <TrendingUp className="w-8 h-8 text-slate-400 mx-auto" />
        <h2 className="font-display text-base font-semibold text-slate-900">
          Subject Grade Trend & 70/30 Breakdown
        </h2>
        <p className="text-sm text-slate-500 max-w-lg mx-auto">
          Once you submit a termly CBT exam (70% weight), class test (30% weight), or weekly/monthly assessment, your performance trends will appear here.
        </p>
        {onNavigateToExams && (
          <button
            type="button"
            onClick={onNavigateToExams}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap shrink-0"
          >
            <BookOpen className="w-3.5 h-3.5" />
            Go to Available Assessments
          </button>
        )}
      </section>
    );
  }

  if (subjectPoints.length === 0 && continuousAssessments.length > 0) {
    return (
      <section className="no-print bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-900">
            Weekly Assignments & Monthly Assessments
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Track your continuous coursework mastery separately from your 70/30 Termly Examination broadsheet.
          </p>
        </div>

        <div className="divide-y divide-slate-100">
          {continuousAssessments.map((att) => {
            const maxMarks = att.maxMarks || getExamMaxMarks({ assessmentType: att.assessmentType, totalMarks: att.maxMarks || 0 });
            const pct = Math.min(100, Math.round((att.examScore / Math.max(1, maxMarks)) * 100));
            return (
              <div
                key={att.id}
                className="py-3 flex flex-col md:flex-row md:items-center justify-between gap-3"
              >
                <div className="min-w-0 md:w-64 shrink-0">
                  <p className="text-sm font-semibold text-slate-900 truncate">{att.examTitle}</p>
                  <p className="text-xs text-slate-500">
                    {att.subject} · {att.classId} · {getAssessmentTypeLabel(att.assessmentType)}
                  </p>
                </div>

                <div className="flex-1 min-w-0">
                  <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-700 transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    {pct}% mastery · {att.correctCount.toFixed(1)}/{att.totalQuestions} questions equivalent
                  </p>
                </div>

                <div className="flex items-center justify-between md:justify-end gap-4 shrink-0 tabular-nums">
                  <span className="font-mono text-sm font-bold text-slate-900">
                    {att.examScore.toFixed(1)}
                    <span className="text-xs font-normal text-slate-400"> / {maxMarks}</span>
                  </span>
                  {onOpenAttemptSlip && (
                    <button
                      type="button"
                      onClick={() => onOpenAttemptSlip(att)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                    >
                      <FileCheck2 className="w-3.5 h-3.5" />
                      Slip
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <section className="no-print bg-white border border-slate-200 rounded-xl p-6 space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-900">
            Subject Grade Trend & 70/30 Contribution
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Visualizes your combined academic standing across subjects, separating CBT Exam marks (/70) from Continuous Assessment test marks (/30).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setViewMode('stacked')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'stacked'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              70/30 Stacked Trend
            </button>
            <button
              type="button"
              onClick={() => setViewMode('normalized')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'normalized'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Exam vs Test % Mastery
            </button>
          </div>

          <select
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as SortMode)}
            aria-label="Sort subject grade trend"
            className="px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg bg-white text-slate-700"
          >
            <option value="chronological">Order: Assessment Sequence</option>
            <option value="score_desc">Order: Highest Total Score</option>
            <option value="subject_az">Order: Subject A–Z</option>
          </select>
        </div>
      </div>

      {/* 4-Column KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-lg bg-slate-50 border border-slate-200/80">
          <p className="text-xs font-medium text-slate-500">Overall Average</p>
          <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {summary.avgTotal.toFixed(1)}
            <span className="text-xs font-normal text-slate-500"> / 100</span>
          </p>
          <p className="text-xs text-slate-600 mt-1">
            Grade {summary.overallGrade} · {subjectPoints.length} subject{subjectPoints.length === 1 ? '' : 's'}
          </p>
        </div>

        <div className="p-4 rounded-lg bg-slate-50 border border-slate-200/80">
          <p className="text-xs font-medium text-slate-500">CBT Exam Avg (70% Weight)</p>
          <p className="font-mono text-2xl font-bold text-blue-700 mt-1 tabular-nums">
            {summary.avgExam.toFixed(1)}
            <span className="text-xs font-normal text-slate-500"> / 70</span>
          </p>
          <p className="text-xs text-slate-600 mt-1 tabular-nums">
            {summary.avgExamPct}% mastery of exam weight
          </p>
        </div>

        <div className="p-4 rounded-lg bg-slate-50 border border-slate-200/80">
          <p className="text-xs font-medium text-slate-500">CA Test Avg (30% Weight)</p>
          <p className="font-mono text-2xl font-bold text-teal-700 mt-1 tabular-nums">
            {summary.avgTest.toFixed(1)}
            <span className="text-xs font-normal text-slate-500"> / 30</span>
          </p>
          <p className="text-xs text-slate-600 mt-1 tabular-nums">
            {summary.avgTestPct}% mastery of test weight
          </p>
        </div>

        <div className="p-4 rounded-lg bg-slate-50 border border-slate-200/80">
          <p className="text-xs font-medium text-slate-500">Strongest Subject</p>
          <p className="font-display text-lg font-bold text-slate-900 mt-1 truncate">
            {summary.topSubject?.subject || '—'}
          </p>
          <p className="text-xs text-slate-600 mt-1 font-mono tabular-nums">
            {summary.topSubject
              ? `${summary.topSubject.totalScore.toFixed(1)}/100 (${summary.topSubject.examScore.toFixed(0)}E + ${summary.topSubject.testScore.toFixed(0)}T)`
              : '—'}
          </p>
        </div>
      </div>

      {/* Legend Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 text-xs text-slate-600 pt-1">
        <div className="flex flex-wrap items-center gap-5">
          {viewMode === 'stacked' ? (
            <>
              <span className="inline-flex items-center gap-2">
                <span className="w-3 h-3 rounded-xs bg-blue-700 inline-block shrink-0" />
                <span>CBT Exam Score (/70)</span>
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="w-3 h-3 rounded-xs bg-teal-600 inline-block shrink-0" />
                <span>CA Test Score (/30)</span>
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="w-4 h-0.5 bg-slate-900 inline-block shrink-0" />
                <span>Combined Grade Trend (/100)</span>
              </span>
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-2">
                <span className="w-3 h-3 rounded-xs bg-blue-700 inline-block shrink-0" />
                <span>Exam Mastery (% of 70)</span>
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="w-3 h-3 rounded-xs bg-teal-600 inline-block shrink-0" />
                <span>Test Mastery (% of 30)</span>
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="w-4 h-0.5 bg-slate-900 inline-block shrink-0" />
                <span>Composite Total (/100)</span>
              </span>
            </>
          )}
        </div>
        <span className="text-[11px] text-slate-400">
          Dashed guides: 75 (A1 Distinction) · 50 (C6 Credit)
        </span>
      </div>

      {/* Recharts Visualization */}
      <div className="w-full h-80 min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          {viewMode === 'stacked' ? (
            <ComposedChart
              data={subjectPoints}
              margin={{ top: 12, right: 16, left: -12, bottom: 8 }}
              barCategoryGap="24%"
            >
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" />
              <XAxis
                dataKey="shortSubject"
                tick={{ fontSize: 12, fill: '#475569' }}
                axisLine={{ stroke: '#CBD5E1' }}
                tickLine={false}
              />
              <YAxis
                domain={[0, 100]}
                ticks={[0, 25, 50, 75, 100]}
                tick={{ fontSize: 11, fill: '#64748B' }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                cursor={{ fill: 'rgba(241, 245, 249, 0.7)' }}
                content={<GradeTrendTooltip viewMode={viewMode} />}
              />
              <ReferenceLine
                y={75}
                stroke="#16A34A"
                strokeDasharray="4 4"
                strokeOpacity={0.65}
              />
              <ReferenceLine
                y={50}
                stroke="#D97706"
                strokeDasharray="4 4"
                strokeOpacity={0.65}
              />
              <Bar
                dataKey="examScore"
                name="CBT Exam (/70)"
                stackId="total"
                fill="#1D4ED8"
                maxBarSize={52}
                radius={[0, 0, 4, 4]}
              />
              <Bar
                dataKey="testScore"
                name="CA Test (/30)"
                stackId="total"
                fill="#0D9488"
                maxBarSize={52}
                radius={[4, 4, 0, 0]}
              />
              <Line
                type="monotone"
                dataKey="totalScore"
                name="Total (/100)"
                stroke="#0F172A"
                strokeWidth={2.5}
                dot={{ r: 4, fill: '#FFFFFF', stroke: '#0F172A', strokeWidth: 2 }}
                activeDot={{ r: 6, fill: '#1D4ED8', stroke: '#FFFFFF', strokeWidth: 2 }}
              />
            </ComposedChart>
          ) : (
            <ComposedChart
              data={subjectPoints}
              margin={{ top: 12, right: 16, left: -12, bottom: 8 }}
              barCategoryGap="22%"
            >
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" />
              <XAxis
                dataKey="shortSubject"
                tick={{ fontSize: 12, fill: '#475569' }}
                axisLine={{ stroke: '#CBD5E1' }}
                tickLine={false}
              />
              <YAxis
                domain={[0, 100]}
                ticks={[0, 25, 50, 75, 100]}
                tick={{ fontSize: 11, fill: '#64748B' }}
                axisLine={false}
                tickLine={false}
                unit="%"
              />
              <Tooltip
                cursor={{ fill: 'rgba(241, 245, 249, 0.7)' }}
                content={<GradeTrendTooltip viewMode={viewMode} />}
              />
              <ReferenceLine
                y={75}
                stroke="#16A34A"
                strokeDasharray="4 4"
                strokeOpacity={0.65}
              />
              <ReferenceLine
                y={50}
                stroke="#D97706"
                strokeDasharray="4 4"
                strokeOpacity={0.65}
              />
              <Bar
                dataKey="examPct"
                name="Exam Mastery (%)"
                fill="#1D4ED8"
                maxBarSize={26}
                radius={[4, 4, 0, 0]}
              />
              <Bar
                dataKey="testPct"
                name="Test Mastery (%)"
                fill="#0D9488"
                maxBarSize={26}
                radius={[4, 4, 0, 0]}
              />
              <Line
                type="monotone"
                dataKey="totalScore"
                name="Total (/100)"
                stroke="#0F172A"
                strokeWidth={2}
                strokeDasharray="3 3"
                dot={{ r: 3.5, fill: '#FFFFFF', stroke: '#0F172A', strokeWidth: 2 }}
              />
            </ComposedChart>
          )}
        </ResponsiveContainer>
      </div>

      {/* Subject-by-Subject 70/30 Contribution Breakdown */}
      <div className="pt-4 border-t border-slate-100">
        <div className="flex items-center justify-between gap-4 mb-3">
          <h3 className="text-xs font-semibold text-slate-700">
            Subject 70/30 Score Contribution Breakdown
          </h3>
          <span className="text-[11px] text-slate-400">
            Proportional width reflects marks out of 100
          </span>
        </div>

        <div className="divide-y divide-slate-100">
          {subjectPoints.map((pt) => (
            <div
              key={pt.key}
              className="py-3 flex flex-col md:flex-row md:items-center justify-between gap-3"
            >
              <div className="min-w-0 md:w-52 shrink-0">
                <p className="text-sm font-semibold text-slate-900 truncate">{pt.subject}</p>
                <p className="text-xs text-slate-500">
                  {pt.classId} · {pt.examRecordedAuto ? 'Exam Synced' : 'Test Recorded'}
                </p>
              </div>

              <div className="flex-1 min-w-0">
                <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden flex">
                  <div
                    className="h-full bg-blue-700 transition-all"
                    style={{ width: `${Math.max(0, Math.min(70, pt.examScore))}%` }}
                    title={`CBT Exam: ${pt.examScore.toFixed(1)} / 70`}
                  />
                  <div
                    className="h-full bg-teal-600 transition-all"
                    style={{ width: `${Math.max(0, Math.min(30, pt.testScore))}%` }}
                    title={`CA Test: ${pt.testScore.toFixed(1)} / 30`}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1 tabular-nums">
                  <span>
                    Exam: <strong className="font-mono text-slate-800">{pt.examScore.toFixed(1)}</strong>/70
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    Test: <strong className="font-mono text-slate-800">{pt.testScore.toFixed(1)}</strong>/30
                  </span>
                  <span>
                    {pt.totalScore > 0
                      ? `${pt.examShareOfEarned}% Exam / ${pt.testShareOfEarned}% Test`
                      : 'Awaiting scores'}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between md:justify-end gap-4 shrink-0 tabular-nums">
                <div className="text-right">
                  <span className="font-mono text-sm font-bold text-slate-900">
                    {pt.totalScore.toFixed(1)}
                  </span>
                  <span className="text-xs text-slate-400"> / 100</span>
                  <span className="ml-2 font-mono text-xs font-bold text-blue-700">
                    {pt.grade}
                  </span>
                </div>
                {pt.attempt && onOpenAttemptSlip && (
                  <button
                    type="button"
                    onClick={() => onOpenAttemptSlip(pt.attempt!)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    <FileCheck2 className="w-3.5 h-3.5" />
                    Slip
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {continuousAssessments.length > 0 && (
        <div className="pt-4 border-t border-slate-100">
          <div className="flex items-center justify-between gap-4 mb-3">
            <h3 className="text-xs font-semibold text-slate-700">
              Weekly Assignments & Monthly Assessments
            </h3>
            <span className="text-[11px] text-slate-400">
              Tracked separately from Termly 70/30 broadsheet
            </span>
          </div>

          <div className="divide-y divide-slate-100">
            {continuousAssessments.map((att) => {
              const maxMarks = att.maxMarks || getExamMaxMarks({ assessmentType: att.assessmentType, totalMarks: att.maxMarks || 0 });
              const pct = Math.min(100, Math.round((att.examScore / Math.max(1, maxMarks)) * 100));
              return (
                <div
                  key={att.id}
                  className="py-3 flex flex-col md:flex-row md:items-center justify-between gap-3"
                >
                  <div className="min-w-0 md:w-60 shrink-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">{att.examTitle}</p>
                    <p className="text-xs text-slate-500">
                      {att.subject} · {att.classId} · {getAssessmentTypeLabel(att.assessmentType)}
                    </p>
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-indigo-600 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                      {pct}% mastery · {att.gradedByAi ? 'Balanced correlation graded' : 'Auto-graded'}
                    </p>
                  </div>

                  <div className="flex items-center justify-between md:justify-end gap-4 shrink-0 tabular-nums">
                    <span className="font-mono text-sm font-bold text-slate-900">
                      {att.examScore.toFixed(1)}
                      <span className="text-xs font-normal text-slate-400"> / {maxMarks}</span>
                    </span>
                    {onOpenAttemptSlip && (
                      <button
                        type="button"
                        onClick={() => onOpenAttemptSlip(att)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                      >
                        <FileCheck2 className="w-3.5 h-3.5" />
                        Slip
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};
