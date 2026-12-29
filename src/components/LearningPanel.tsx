import React, { useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  Crosshair,
  Eye,
  EyeOff,
  GraduationCap,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  SkipForward,
  Sparkles,
  Target,
  X,
} from 'lucide-react';
import { BALL_HEX } from '../game/constants';
import { DRILLS, FRACTION_CHART, type AimAnalysis, type DrillDef, type DrillId } from '../game/drills';
import type { GuideLevel } from '../game/types';

interface LearningPanelProps {
  activeDrill: DrillDef;
  stepIndex: number;
  drillPrompt: string;
  analysis: AimAnalysis | null;
  guideLevel: GuideLevel;
  pottedCount: number;
  attemptCount: number;
  streak: number;
  avgCueTravel: number | null;
  feedback: string | null;
  suggestedPower?: number;
  suggestedSpinX?: number;
  suggestedSpinY?: number;
  onSelectDrill: (id: DrillId) => void;
  onChangeGuideLevel: (level: GuideLevel) => void;
  onSnapIdealAim: () => void;
  onApplySpinPower?: () => void;
  onRepeatShot: () => void;
  onNextShot: () => void;
}

const BallOverlapSvg: React.FC<{ color: string; offset: number; size?: number }> = ({
  color,
  offset,
  size = 42,
}) => {
  const r = 11;
  const cx = size / 2;
  const cy = size / 2;
  const cueX = cx + offset * (r * 1.9);
  return (
    <svg width={size + 16} height={size} viewBox={`0 0 ${size + 16} ${size}`} className="shrink-0">
      {/* Object ball */}
      <circle cx={cx + 8 - (offset * r) * 0.4} cy={cy} r={r} fill={color} stroke="rgba(255,255,255,0.45)" strokeWidth="1" />
      {/* Translucent cue ball overlap */}
      <circle
        cx={cueX + 8 - (offset * r) * 0.4}
        cy={cy}
        r={r}
        fill="rgba(247, 242, 231, 0.72)"
        stroke="#ffffff"
        strokeWidth="1.2"
        strokeDasharray="2.5 2"
      />
      {/* Cue ball center crosshair */}
      <circle cx={cueX + 8 - (offset * r) * 0.4} cy={cy} r={1.8} fill="#d4af37" />
    </svg>
  );
};

function formatTipSummary(power?: number, spinX?: number, spinY?: number): string {
  const parts: string[] = [];
  const sy = spinY ?? 0;
  const sx = spinX ?? 0;
  if (Math.abs(sy) >= 0.05) {
    parts.push(`${sy > 0 ? '+' : ''}${Math.round(sy * 100)}% ${sy > 0 ? 'top' : 'low'}`);
  }
  if (Math.abs(sx) >= 0.05) {
    parts.push(`${sx > 0 ? '+' : ''}${Math.round(sx * 100)}% ${sx > 0 ? 'R' : 'L'}`);
  }
  if (parts.length === 0) parts.push('Center');
  if (typeof power === 'number') parts.push(`${Math.round(power * 100)}%`);
  return parts.join(' · ');
}

export const LearningPanel: React.FC<LearningPanelProps> = ({
  activeDrill,
  stepIndex,
  drillPrompt,
  analysis,
  guideLevel,
  pottedCount,
  attemptCount,
  streak,
  avgCueTravel,
  feedback,
  suggestedPower,
  suggestedSpinX,
  suggestedSpinY,
  onSelectDrill,
  onChangeGuideLevel,
  onSnapIdealAim,
  onApplySpinPower,
  onRepeatShot,
  onNextShot,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const [showDrillPicker, setShowDrillPicker] = useState(false);
  const [showCheatSheet, setShowCheatSheet] = useState(false);

  const hasSpinPreset =
    onApplySpinPower &&
    (Math.abs(suggestedSpinX ?? 0) >= 0.05 ||
      Math.abs(suggestedSpinY ?? 0) >= 0.05 ||
      activeDrill.id === 'SPIN_BREAK_BUILDER' ||
      activeDrill.id === 'RED_TO_COLOR');

  if (collapsed) {
    return (
      <>
        <div className="pointer-events-none fixed left-2.5 top-[76px] sm:top-[78px] z-20 flex flex-col items-start gap-1.5 max-w-[260px]">
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="pointer-events-auto inline-flex items-center gap-1.5 bg-[#0c1410]/90 hover:bg-[#14221b]/95 backdrop-blur-md border border-[#d4af37]/45 rounded-full px-3 py-1.5 shadow-xl text-[#fff4d1] text-[11px] font-semibold transition cursor-pointer"
            title="Show Coach bar (Ghost / Blind / Ideal controls)"
          >
            <GraduationCap className="w-3.5 h-3.5 text-[#d4af37] shrink-0" />
            <span className="truncate">{activeDrill.shortTitle}</span>
            <PanelLeftOpen className="w-3.5 h-3.5 text-[#d4af37] shrink-0" />
          </button>

          {feedback && (
            <div className="pointer-events-auto rounded-xl bg-[#0e1913]/92 border border-emerald-400/35 px-2.5 py-1 text-[10px] text-emerald-100 shadow-lg leading-snug">
              {feedback}
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      {/* Compact top-left Academy card (sits cleanly beneath scoreboard on mobile & desktop) */}
      <div className="pointer-events-none fixed left-2.5 right-2.5 sm:right-auto sm:w-[320px] top-[76px] sm:top-[78px] z-20 flex flex-col gap-1.5">
        <div className="pointer-events-auto bg-[#0c1410]/92 backdrop-blur-md border border-[#d4af37]/40 rounded-2xl p-2.5 shadow-2xl text-[#f3efe6]">
          {/* Drill header + picker + Tips + Hide */}
          <div className="flex items-center justify-between gap-1.5 mb-1.5">
            <button
              type="button"
              onClick={() => setShowDrillPicker((v) => !v)}
              className="flex items-center gap-1.5 text-left hover:text-[#fff4d1] transition cursor-pointer min-w-0"
            >
              <GraduationCap className="w-3.5 h-3.5 text-[#d4af37] shrink-0" />
              <span className="text-[11px] font-bold truncate">{activeDrill.shortTitle}</span>
              {activeDrill.totalSteps > 0 && (
                <span className="text-[10px] text-[#d4af37] font-semibold tabular-nums shrink-0">
                  {((stepIndex % activeDrill.totalSteps) + activeDrill.totalSteps) % activeDrill.totalSteps + 1}/
                  {activeDrill.totalSteps}
                </span>
              )}
              <ChevronDown className="w-3 h-3 opacity-70 shrink-0" />
            </button>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setShowCheatSheet(true)}
                className="px-2 py-0.5 rounded-lg bg-white/8 hover:bg-white/15 border border-white/10 text-[10px] font-semibold text-[#e7e2d5] flex items-center gap-1 cursor-pointer"
                title="Open aiming & break-building cheat sheet"
              >
                <BookOpen className="w-3 h-3 text-[#d4af37]" />
                <span>Tips</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowDrillPicker(false);
                  setCollapsed(true);
                }}
                className="px-1.5 py-0.5 rounded-lg bg-white/8 hover:bg-white/15 border border-white/10 text-[10px] font-semibold text-[#c9d3cd] hover:text-white flex items-center gap-1 cursor-pointer"
                title="Hide left Coach bar for an unobstructed table view"
              >
                <PanelLeftClose className="w-3 h-3" />
                <span>Hide</span>
              </button>
            </div>
          </div>

          <p className="text-[10px] leading-snug text-[#c8d1cb] mb-2">{drillPrompt}</p>

          {/* Suggested Spin & Power One-Tap Preset */}
          {hasSpinPreset && (
            <button
              type="button"
              onClick={onApplySpinPower}
              className="w-full mb-2 px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-amber-100 text-[10px] font-semibold flex items-center justify-between gap-2 transition cursor-pointer"
              title="Load suggested spin tip and shot power and open the spin pad"
            >
              <span className="flex items-center gap-1.5">
                <Sparkles className="w-3 h-3 text-[#d4af37] shrink-0" />
                <span>Apply Tip &amp; Power</span>
              </span>
              <span className="text-[9.5px] font-bold text-[#fff4d1] tabular-nums">
                {formatTipSummary(suggestedPower, suggestedSpinX, suggestedSpinY)}
              </span>
            </button>
          )}

          {/* Live Real-Life Fractional Aiming Diagram */}
          {analysis && (
            <div
              className={`flex items-center gap-2 rounded-xl px-2 py-1.5 mb-2 border ${
                analysis.isTooNarrow
                  ? 'bg-red-950/50 border-red-400/50'
                  : 'bg-black/35 border-white/10'
              }`}
            >
              <BallOverlapSvg
                color={BALL_HEX[analysis.targetColor]}
                offset={analysis.svgOffset}
                size={38}
              />
              <div className="min-w-0 flex-1 leading-tight">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] font-bold text-[#fff4d1]">{analysis.fractionLabel}</span>
                  <span className="text-[10px] font-semibold text-sky-300 tabular-nums">
                    {analysis.cutDeg}° {analysis.side === 'straight' ? '' : analysis.side}
                  </span>
                </div>
                <p className="text-[9.5px] text-[#c0cabf] mt-0.5 leading-snug">{analysis.tip}</p>
              </div>
            </div>
          )}

          {/* Guide Toggle + Quick Drill Controls */}
          <div className="flex items-center justify-between gap-1.5 flex-wrap">
            <div className="inline-flex rounded-lg bg-black/40 border border-white/10 p-0.5">
              {(
                [
                  { id: 'FULL', label: 'Coach', icon: Eye },
                  { id: 'GHOST', label: 'Ghost', icon: Target },
                  { id: 'NONE', label: 'Blind', icon: EyeOff },
                ] as Array<{ id: GuideLevel; label: string; icon: React.ComponentType<{ className?: string }> }>
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => onChangeGuideLevel(id)}
                  className={`px-1.5 py-0.5 rounded-md text-[9.5px] font-semibold flex items-center gap-1 transition cursor-pointer ${
                    guideLevel === id
                      ? 'bg-[#d4af37]/30 text-[#fff4d1]'
                      : 'text-[#9aa69e] hover:text-white'
                  }`}
                >
                  <Icon className="w-2.5 h-2.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              {analysis && !analysis.isTooNarrow && (
                <button
                  type="button"
                  onClick={onSnapIdealAim}
                  className="px-2 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 text-[9.5px] font-semibold flex items-center gap-1 cursor-pointer"
                  title="Snap cue to exact ghost-ball pot line"
                >
                  <Crosshair className="w-2.5 h-2.5" />
                  <span>Ideal</span>
                </button>
              )}
              <button
                type="button"
                onClick={onRepeatShot}
                className="p-1 rounded-lg bg-white/8 hover:bg-white/15 border border-white/10 text-[#e7e2d5] cursor-pointer"
                title="Repeat this exact shot"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={onNextShot}
                className="p-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 cursor-pointer"
                title="Next drill shot / angle"
              >
                <SkipForward className="w-3 h-3" />
              </button>
            </div>
          </div>

          {/* Drill stats strip */}
          <div className="mt-1.5 pt-1.5 border-t border-white/10 flex items-center justify-between text-[9.5px] text-[#aeb9b2] tabular-nums">
            <span>
              Potted <strong className="text-emerald-300">{pottedCount}</strong>/{attemptCount}
            </span>
            <span>
              Streak <strong className="text-[#fff4d1]">{streak}</strong>
            </span>
            {avgCueTravel !== null && (
              <span>
                Avg white{' '}
                <strong className={avgCueTravel <= 0.85 ? 'text-emerald-300' : 'text-amber-300'}>
                  {avgCueTravel.toFixed(2)}m
                </strong>
              </span>
            )}
          </div>
        </div>

        {/* Post-shot coaching feedback pill */}
        {feedback && (
          <div className="pointer-events-auto rounded-xl bg-[#0e1913]/95 border border-emerald-400/40 px-3 py-1.5 text-[10.5px] text-emerald-100 shadow-lg leading-snug">
            {feedback}
          </div>
        )}

        {/* Drill picker dropdown */}
        {showDrillPicker && (
          <div className="pointer-events-auto max-h-[55vh] overflow-y-auto rounded-2xl bg-[#0e1712]/96 backdrop-blur-md border border-[#d4af37]/45 shadow-2xl p-1.5 space-y-1">
            {DRILLS.map((drill) => {
              const active = drill.id === activeDrill.id;
              return (
                <button
                  key={drill.id}
                  type="button"
                  onClick={() => {
                    onSelectDrill(drill.id);
                    setShowDrillPicker(false);
                  }}
                  className={`w-full text-left px-2.5 py-2 rounded-xl border transition cursor-pointer ${
                    active
                      ? 'bg-[#d4af37]/20 border-[#d4af37]/70 text-[#fff4d1]'
                      : 'border-transparent hover:bg-white/8 text-[#d8deda]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold">{drill.title}</span>
                    <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-black/40 text-[#d4af37] shrink-0">
                      {drill.category}
                    </span>
                  </div>
                  <p className="text-[10px] opacity-75 mt-0.5 leading-snug">{drill.goal}</p>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Real-Life Snooker Aiming & Break-Building Cheat Sheet Modal */}
      {showCheatSheet && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowCheatSheet(false)}
        >
          <div
            className="max-w-md w-full max-h-[86vh] overflow-y-auto bg-[#0e1712] border border-[#d4af37]/45 rounded-2xl p-5 shadow-2xl text-[#f3efe6]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-[#d4af37]" />
                <h3 className="text-sm font-bold text-white">Real-Life Snooker Aiming Guide</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowCheatSheet(false)}
                className="p-1 rounded-lg text-[#9ca8a0] hover:text-white hover:bg-white/10 cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Fractional Aiming Table */}
            <div className="mb-3.5">
              <div className="text-[10px] uppercase tracking-wider text-[#d4af37] font-semibold mb-1.5">
                Fractional Aiming Chart (Standing Behind Shot)
              </div>
              <div className="space-y-1.5">
                {FRACTION_CHART.map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between gap-2 bg-black/30 rounded-xl px-2.5 py-1.5 border border-white/10"
                  >
                    <div className="flex items-center gap-2">
                      <BallOverlapSvg color="#b8111b" offset={row.offset} size={32} />
                      <div className="leading-tight">
                        <div className="text-xs font-bold text-white">{row.label}</div>
                        <div className="text-[10px] text-[#a9b4ad]">{row.note}</div>
                      </div>
                    </div>
                    <span className="text-[11px] font-bold text-sky-300 tabular-nums">{row.angle}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Golden Rules */}
            <div className="space-y-2 text-[11px] text-[#d6dcd8] leading-relaxed">
              <div className="bg-black/30 rounded-xl p-2.5 border border-white/10">
                <strong className="text-[#fff4d1]">1. The 30° &amp; 90° Cue Ball Rules:</strong> A
                rolling cue ball leaves cuts around ~30°–34° (1/4 to 3/4 ball). A pure{' '}
                <em>stun</em> shot leaves along the 90° tangent line. Backspin (<em>screw</em>)
                pulls back below it.
              </div>
              <div className="bg-black/30 rounded-xl p-2.5 border border-white/10">
                <strong className="text-[#fff4d1]">2. Ronnie / Ding Break-Building Secret:</strong>{' '}
                Move the white ball as <em>little as possible</em> (ideally 0.2m–0.8m). Stay in the
                Black/Pink triangle zone with a gentle 20°–35° angle so you rarely cross the table.
              </div>
              <div className="bg-black/30 rounded-xl p-2.5 border border-white/10">
                <strong className="text-[#fff4d1]">3. Real-Life Pre-Shot Routine:</strong> Stand
                behind the shot → pick your fraction → step straight down onto the line → pause at
                the white → deliver straight with smooth medium pace.
              </div>
              <div className="bg-black/30 rounded-xl p-2.5 border border-white/10">
                <strong className="text-[#fff4d1]">4. Train Your Eyes with Blind Mode:</strong> Hit{' '}
                <em>Ideal</em> to see the real fraction, then switch to <em>Ghost</em> or{' '}
                <em>Blind</em> and repeat the shot 5 times!
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowCheatSheet(false)}
              className="mt-4 w-full py-2 rounded-xl bg-[#d4af37] text-[#0e1712] text-xs font-bold hover:brightness-105 transition cursor-pointer"
            >
              Back to Drill
            </button>
          </div>
        </div>
      )}
    </>
  );
};
