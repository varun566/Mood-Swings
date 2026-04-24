import { useMemo, useState, useEffect } from 'react'
import { Line, Doughnut } from 'react-chartjs-2'
import type { ChartData, ChartOptions } from 'chart.js'
import { Download } from 'lucide-react'
import {
  ALL_EMOTIONS,
  EMOTION_LABELS,
  EMOTION_COLORS,
  getCssVar,
} from '@/constants'
import { useSettings } from '@/contexts/SettingsContext'
import type { BlinkCounts, TimelinePoint } from '@/types'

interface AnalyticsPanelProps {
  sessionStart: number | null
  sessionEnd: number | null
  totalDetections: number
  emotionCounts: Record<string, number>
  timelineData: TimelinePoint[]
  isDetecting: boolean
  blinkCounts: BlinkCounts
  blinkRatePerMin: number
  drowsinessScore: number
  isDrowsy: boolean
}

function formatTime(ms: number): string {
  const s = Math.floor(ms / 1000)
  const m = Math.floor(s / 60)
  const h = Math.floor(m / 60)
  const sec = String(s % 60).padStart(2, '0')
  const min = String(m % 60).padStart(2, '0')
  if (h > 0) return `${h}:${min}:${sec}`
  return `${min}:${sec}`
}

function downloadTextFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

const card = 'bg-surface border border-border-subtle rounded-[12px] p-5'

export function AnalyticsPanel({
  sessionStart,
  sessionEnd,
  totalDetections,
  emotionCounts,
  timelineData,
  isDetecting,
  blinkCounts,
  blinkRatePerMin,
  drowsinessScore,
  isDrowsy,
}: AnalyticsPanelProps) {
  const { settings } = useSettings()

  // Tick every second while detecting so the timer counts up live
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!isDetecting) return
    const id = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(id)
  }, [isDetecting])

  // During detection: live count-up. After stop: frozen at final duration. Never started: 0.
  const elapsed = sessionStart
    ? (isDetecting ? Date.now() : (sessionEnd ?? sessionStart)) - sessionStart
    : 0

  const dominantData = useMemo(() => {
    const entries = Object.entries(emotionCounts).filter(([, v]) => v > 0)
    const total = entries.reduce((sum, [, count]) => sum + count, 0)
    if (entries.length === 0 || total === 0) return null
    entries.sort((a, b) => b[1] - a[1])
    const [emotion, count] = entries[0]
    return {
      emotion,
      count,
      percent: (count / total) * 100,
    }
  }, [emotionCounts])

  const avgConfidence = useMemo(() => {
    if (timelineData.length === 0) return 0
    const sum = timelineData.reduce((acc, point) => acc + point.confidence, 0)
    return sum / timelineData.length
  }, [timelineData])

  const peakConfidence = useMemo(() => {
    if (timelineData.length === 0) return 0
    return Math.max(...timelineData.map((point) => point.confidence))
  }, [timelineData])

  const emotionSwitchRatePerMin = useMemo(() => {
    if (timelineData.length < 2 || elapsed <= 0) return 0
    let transitions = 0
    for (let i = 1; i < timelineData.length; i += 1) {
      if (timelineData[i].emotion !== timelineData[i - 1].emotion) transitions += 1
    }
    return transitions / Math.max(elapsed / 60000, 1 / 60)
  }, [elapsed, timelineData])

  const timelineChartData: ChartData<'line'> = useMemo(() => {
    const recent = timelineData.slice(-60)
    return {
      labels: recent.map((d) =>
        new Date(d.time).toLocaleTimeString([], { minute: '2-digit', second: '2-digit' })
      ),
      datasets: ALL_EMOTIONS.map((e) => ({
        label: EMOTION_LABELS[e],
        data: recent.map((d) => (d.emotion === e ? d.confidence : 0)),
        borderColor: EMOTION_COLORS[e],
        borderWidth: e === dominantData?.emotion ? 2.5 : 1.5,
        pointRadius: 0,
        tension: 0.3,
        fill: false,
      })),
    }
  }, [timelineData, dominantData?.emotion])

  const confidenceTrendData: ChartData<'line'> = useMemo(() => {
    const recent = timelineData.slice(-60)
    return {
      labels: recent.map((d) =>
        new Date(d.time).toLocaleTimeString([], { minute: '2-digit', second: '2-digit' })
      ),
      datasets: [
        {
          label: 'Top confidence',
          data: recent.map((d) => Math.round(d.confidence * 100)),
          borderColor: '#38bdf8',
          backgroundColor: 'rgba(56, 189, 248, 0.15)',
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.35,
          fill: true,
        },
      ],
    }
  }, [timelineData])

  const timelineOptions: ChartOptions<'line'> = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index' as const, intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: getCssVar('--color-chart-tooltip-bg'),
          titleColor: getCssVar('--color-text-primary'),
          bodyColor: getCssVar('--color-text-secondary'),
          borderColor: getCssVar('--color-chart-tooltip-border'),
          borderWidth: 1,
          titleFont: { family: 'Inter' },
          bodyFont: { family: '"JetBrains Mono"', size: 11 },
          padding: 10,
        },
      },
      scales: {
        x: {
          grid: { color: getCssVar('--color-chart-grid') },
          ticks: { color: getCssVar('--color-chart-tick'), font: { family: '"JetBrains Mono"', size: 10 }, maxTicksLimit: 6 },
        },
        y: {
          min: 0,
          max: 1,
          grid: { color: getCssVar('--color-chart-grid') },
          ticks: {
            color: getCssVar('--color-chart-tick'),
            font: { family: '"JetBrains Mono"', size: 10 },
            callback: (v) => `${Math.round(Number(v) * 100)}%`,
            stepSize: 0.25,
          },
        },
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.darkMode]
  )

  const confidenceTrendOptions: ChartOptions<'line'> = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: getCssVar('--color-chart-tooltip-bg'),
          titleColor: getCssVar('--color-text-primary'),
          bodyColor: getCssVar('--color-text-secondary'),
          borderColor: getCssVar('--color-chart-tooltip-border'),
          borderWidth: 1,
          bodyFont: { family: '"JetBrains Mono"', size: 11 },
          padding: 10,
          callbacks: {
            label: (ctx) => ` ${ctx.parsed.y}%`,
          },
        },
      },
      scales: {
        x: {
          grid: { color: getCssVar('--color-chart-grid') },
          ticks: { color: getCssVar('--color-chart-tick'), font: { family: '"JetBrains Mono"', size: 10 }, maxTicksLimit: 6 },
        },
        y: {
          min: 0,
          max: 100,
          grid: { color: getCssVar('--color-chart-grid') },
          ticks: {
            color: getCssVar('--color-chart-tick'),
            font: { family: '"JetBrains Mono"', size: 10 },
            callback: (v) => `${v}%`,
            stepSize: 20,
          },
        },
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.darkMode]
  )

  const donutData: ChartData<'doughnut'> = useMemo(() => {
    const counts = ALL_EMOTIONS.map((e) => emotionCounts[e] || 0)
    return {
      labels: ALL_EMOTIONS.map((e) => EMOTION_LABELS[e]),
      datasets: [
        {
          data: counts,
          backgroundColor: ALL_EMOTIONS.map((e) => EMOTION_COLORS[e]),
          borderColor: getCssVar('--color-border-subtle'),
          borderWidth: 1,
          hoverOffset: 4,
        },
      ],
    }
  }, [emotionCounts])

  const donutOptions: ChartOptions<'doughnut'> = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      cutout: '65%',
      animation: false,
      plugins: {
        legend: {
          position: 'right' as const,
          labels: {
            color: getCssVar('--color-text-secondary'),
            font: { family: 'Inter', size: 11 },
            boxWidth: 10,
            boxHeight: 10,
            padding: 8,
          },
        },
        tooltip: {
          backgroundColor: getCssVar('--color-chart-tooltip-bg'),
          titleColor: getCssVar('--color-text-primary'),
          bodyColor: getCssVar('--color-text-secondary'),
          borderColor: getCssVar('--color-chart-tooltip-border'),
          borderWidth: 1,
          bodyFont: { family: '"JetBrains Mono"', size: 11 },
          padding: 10,
        },
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.darkMode]
  )

  const maxCount = Math.max(...Object.values(emotionCounts), 1)
  const summaryText = useMemo(() => {
    const dominantLabel = dominantData ? EMOTION_LABELS[dominantData.emotion as keyof typeof EMOTION_LABELS] : 'N/A'
    const sessionDate = sessionStart ? new Date(sessionStart).toLocaleString() : 'N/A'
    return [
      'Mood Swings - Session Summary',
      `Generated: ${new Date().toLocaleString()}`,
      `Session start: ${sessionDate}`,
      `Duration: ${formatTime(elapsed)}`,
      `Detections: ${totalDetections}`,
      `Dominant emotion: ${dominantLabel}${dominantData ? ` (${dominantData.percent.toFixed(1)}%)` : ''}`,
      `Average confidence: ${Math.round(avgConfidence * 100)}%`,
      `Peak confidence: ${Math.round(peakConfidence * 100)}%`,
      `Blink events: ${blinkCounts.total} (left ${blinkCounts.left}, right ${blinkCounts.right}, both ${blinkCounts.both})`,
      `Blink rate: ${blinkRatePerMin.toFixed(1)}/min`,
      `Drowsiness score: ${Math.round(drowsinessScore * 100)}% (${isDrowsy ? 'HIGH' : 'normal'})`,
      `Emotion switch rate: ${emotionSwitchRatePerMin.toFixed(1)}/min`,
      '',
      'Emotion breakdown:',
      ...ALL_EMOTIONS.map((emotion) => {
        const count = emotionCounts[emotion] || 0
        const percent = totalDetections > 0 ? ((count / totalDetections) * 100).toFixed(1) : '0.0'
        return `- ${EMOTION_LABELS[emotion]}: ${count} (${percent}%)`
      }),
    ].join('\n')
  }, [avgConfidence, blinkCounts, blinkRatePerMin, dominantData, drowsinessScore, elapsed, emotionCounts, emotionSwitchRatePerMin, isDrowsy, peakConfidence, sessionStart, totalDetections])

  return (
    <div className="flex flex-col gap-4">

      {/* Row 1: Stat cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {/* Duration */}
        <div className={card}>
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Duration
          </span>
          <div className="text-[28px] font-semibold font-mono tracking-tight mt-2 text-text-primary">
            {formatTime(elapsed)}
          </div>
        </div>

        {/* Detections */}
        <div className={card}>
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Detections
          </span>
          <div className="text-[28px] font-semibold font-mono tracking-tight mt-2 text-text-primary">
            {totalDetections}
          </div>
        </div>

        {/* Dominant emotion */}
        <div className={`${card} md:col-span-2`}>
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Dominant Emotion
          </span>
          <div className="text-[28px] font-semibold mt-2 capitalize text-accent">
            {dominantData ? EMOTION_LABELS[dominantData.emotion as keyof typeof EMOTION_LABELS] : '—'}
          </div>
          {dominantData && (
            <div className="text-[12px] text-text-secondary font-mono mt-1">
              {dominantData.percent.toFixed(1)}% of detections
            </div>
          )}
        </div>
      </div>

      {/* Row 1b: Blink + alert metrics */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className={card}>
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Blink Rate
          </span>
          <div className="text-[24px] font-semibold font-mono tracking-tight mt-2 text-text-primary">
            {blinkRatePerMin.toFixed(1)}/min
          </div>
        </div>
        <div className={card}>
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Blink Events
          </span>
          <div className="text-[24px] font-semibold font-mono tracking-tight mt-2 text-text-primary">
            {blinkCounts.total}
          </div>
          <div className="text-[11px] text-text-muted font-mono mt-1">
            L {blinkCounts.left} • R {blinkCounts.right} • B {blinkCounts.both}
          </div>
        </div>
        <div className={card}>
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Drowsiness
          </span>
          <div className={`text-[24px] font-semibold font-mono tracking-tight mt-2 ${isDrowsy ? 'text-amber-400' : 'text-text-primary'}`}>
            {Math.round(drowsinessScore * 100)}%
          </div>
        </div>
        <div className={card}>
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Switch Rate
          </span>
          <div className="text-[24px] font-semibold font-mono tracking-tight mt-2 text-text-primary">
            {emotionSwitchRatePerMin.toFixed(1)}/min
          </div>
        </div>
      </div>

      {/* Row 2: Timeline + confidence trend */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className={card}>
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Emotion Timeline
          </span>
          <div className="relative w-full h-[200px] mt-4">
            {timelineData.length > 1 ? (
              <Line data={timelineChartData} options={timelineOptions} />
            ) : (
              <div className="h-full flex items-center justify-center text-text-muted text-[13px] font-mono">
                Collecting data...
              </div>
            )}
          </div>
        </div>

        <div className={card}>
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Confidence Trend
          </span>
          <div className="relative w-full h-[200px] mt-4">
            {timelineData.length > 1 ? (
              <Line data={confidenceTrendData} options={confidenceTrendOptions} />
            ) : (
              <div className="h-full flex items-center justify-center text-text-muted text-[13px] font-mono">
                Collecting confidence data...
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Row 3: Summary card */}
      <div className={card}>
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
              Session Summary Card
            </span>
            <div className="mt-2 text-[20px] font-semibold text-text-primary">
              {dominantData ? EMOTION_LABELS[dominantData.emotion as keyof typeof EMOTION_LABELS] : 'No dominant emotion yet'}
            </div>
            <div className="mt-1 text-[13px] text-text-secondary font-mono">
              Avg confidence {Math.round(avgConfidence * 100)}% • Peak {Math.round(peakConfidence * 100)}% • Blink {blinkRatePerMin.toFixed(1)}/min
            </div>
          </div>
          <button
            onClick={() => downloadTextFile(`mood-swings-summary-${new Date().toISOString().slice(0, 10)}.txt`, summaryText)}
            className="inline-flex items-center gap-1.5 px-[10px] py-[6px] text-[12px] font-medium rounded-[6px] cursor-pointer transition-colors duration-150 bg-accent/10 border border-accent/30 text-accent hover:bg-accent/20"
          >
            <Download className="w-3 h-3" />
            Download Summary
          </button>
        </div>
      </div>

      {/* Row 4: Donut + Table */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Session distribution */}
        <div className={card}>
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Session Distribution
          </span>
          <div className="relative w-full h-[180px] mt-4">
            {totalDetections > 0 ? (
              <Doughnut data={donutData} options={donutOptions} />
            ) : (
              <div className="h-full flex items-center justify-center text-text-muted text-[13px] font-mono">
                No data yet
              </div>
            )}
          </div>
        </div>

        {/* Expressions table */}
        <div className={card}>
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Expressions Detected
          </span>
          <table className="w-full mt-3 border-collapse">
            <thead>
              <tr>
                <th className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted text-left py-2 border-b border-border-subtle">
                  Emotion
                </th>
                <th className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted text-right py-2 border-b border-border-subtle">
                  Count
                </th>
                <th className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted text-right py-2 border-b border-border-subtle">
                  Share
                </th>
              </tr>
            </thead>
            <tbody>
              {ALL_EMOTIONS.map((e) => {
                const count = emotionCounts[e] || 0
                const barWidth = Math.round((count / maxCount) * 60)
                const share = totalDetections > 0 ? (count / totalDetections) * 100 : 0
                return (
                  <tr key={e}>
                    <td className="py-2 text-[13px] capitalize border-b border-border-subtle text-text-secondary">
                      {EMOTION_LABELS[e]}
                    </td>
                    <td className="py-2 text-[13px] font-mono text-text-secondary text-right border-b border-border-subtle">
                      {count}
                      <span
                        className="inline-block h-[3px] rounded-[1px] align-middle ml-2 transition-[width] duration-300 ease-out"
                        style={{ width: `${barWidth}px`, backgroundColor: EMOTION_COLORS[e] }}
                      />
                    </td>
                    <td className="py-2 text-[12px] font-mono text-text-muted text-right border-b border-border-subtle">
                      {share.toFixed(1)}%
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

    </div>
  )
}
