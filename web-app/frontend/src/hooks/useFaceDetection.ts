import { useState, useRef, useCallback, useEffect } from 'react'
import {
  MODEL_URL,
  DETECTION_INTERVAL_MS,
  DETECTION_INTERVAL_MIN_MS,
  DETECTION_INTERVAL_MAX_MS,
  TIMELINE_SAMPLE_MS,
  MAX_TIMELINE_POINTS,
  SENSITIVITY_MAP,
  INPUT_SIZE_MAP,
  ALL_EMOTIONS,
} from '../constants'
import type { EmotionKey } from '../constants'
import type { DetectionResult, TimelinePoint, HistoryEntry, AppSettings, FaceInsights, BlinkState, BlinkCounts } from '../types'

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const s = (ms / 1000).toFixed(1)
  if (Number(s) < 60) return `${s}s`
  const m = Math.floor(ms / 60000)
  const rem = Math.round((ms % 60000) / 1000)
  return `${m}m ${rem}s`
}

const SESSION_WARN_MS = 5 * 60 * 1000   // 5 minutes
const SESSION_MAX_MS  = 10 * 60 * 1000  // 10 minutes
const LATENCY_EMA_ALPHA = 0.2

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function distance(a: faceapi.Point, b: faceapi.Point): number {
  const dx = a.x - b.x
  const dy = a.y - b.y
  return Math.hypot(dx, dy)
}

function eyeAspectRatio(eye: faceapi.Point[]): number {
  if (eye.length < 6) return 0
  const verticalA = distance(eye[1], eye[5])
  const verticalB = distance(eye[2], eye[4])
  const horizontal = distance(eye[0], eye[3]) || 1
  return (verticalA + verticalB) / (2 * horizontal)
}

function buildInsights(
  landmarks: faceapi.FaceLandmarks68,
  expressions: Record<EmotionKey, number>
): FaceInsights {
  const leftEye = landmarks.getLeftEye()
  const rightEye = landmarks.getRightEye()
  const mouth = landmarks.getMouth()
  const leftBrow = landmarks.getLeftEyeBrow()
  const rightBrow = landmarks.getRightEyeBrow()
  const nose = landmarks.getNose()

  const leftEyeAR = eyeAspectRatio(leftEye)
  const rightEyeAR = eyeAspectRatio(rightEye)
  const leftOpen = clamp((leftEyeAR - 0.12) / 0.2, 0, 1)
  const rightOpen = clamp((rightEyeAR - 0.12) / 0.2, 0, 1)

  const upperLip = mouth[13] ?? mouth[3]
  const lowerLip = mouth[19] ?? mouth[9]
  const leftMouth = mouth[0]
  const rightMouth = mouth[6]
  const mouthOpenRaw = upperLip && lowerLip ? distance(upperLip, lowerLip) : 0
  const mouthWidth = leftMouth && rightMouth ? distance(leftMouth, rightMouth) : 1
  const mouthOpen = clamp(mouthOpenRaw / (mouthWidth * 0.45), 0, 1)

  const browCenter = {
    x: ((leftBrow[2]?.x ?? 0) + (rightBrow[2]?.x ?? 0)) / 2,
    y: ((leftBrow[2]?.y ?? 0) + (rightBrow[2]?.y ?? 0)) / 2,
  }
  const noseBridge = nose[0] ?? { x: 0, y: 0 }
  const browRaise = clamp((noseBridge.y - browCenter.y) / 24, 0, 1)

  const eyeMidY = ((leftEye[0]?.y ?? 0) + (rightEye[3]?.y ?? 0)) / 2
  const tiltRad = Math.atan2((rightEye[3]?.y ?? eyeMidY) - (leftEye[0]?.y ?? eyeMidY), (rightEye[3]?.x ?? 1) - (leftEye[0]?.x ?? 0))
  const headTiltDeg = clamp((tiltRad * 180) / Math.PI, -30, 30)

  return {
    blink: 'none',
    leftEyeOpen: leftOpen,
    rightEyeOpen: rightOpen,
    mouthOpen,
    smileScore: expressions.happy ?? 0,
    browRaise,
    headTiltDeg,
  }
}

interface FaceDetectionState {
  modelsLoaded: boolean
  loadingProgress: number
  loadingMessage: string
  loadError: string | null
  latestResult: DetectionResult | null
  faceDetected: boolean
  isDetecting: boolean
  emotionCounts: Record<string, number>
  timelineData: TimelinePoint[]
  historyLog: HistoryEntry[]
  totalDetections: number
  sessionStart: number | null
  sessionEnd: number | null
  sessionWarning: string | null
  fps: number
  latency: number
  detectionCadenceMs: number
  blinkCounts: BlinkCounts
  blinkRatePerMin: number
  drowsinessScore: number
  isDrowsy: boolean
  startDetection: () => void
  stopDetection: () => void
  resetSession: () => void
}

export function useFaceDetection(
  videoRef: React.RefObject<HTMLVideoElement>,
  settings: AppSettings
): FaceDetectionState {
  const [modelsLoaded, setModelsLoaded] = useState(false)
  const [loadingProgress, setLoadingProgress] = useState(0)
  const [loadingMessage, setLoadingMessage] = useState('Initializing...')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [latestResult, setLatestResult] = useState<DetectionResult | null>(null)
  const [faceDetected, setFaceDetected] = useState(false)
  const [isDetecting, setIsDetecting] = useState(false)
  const [emotionCounts, setEmotionCounts] = useState<Record<string, number>>({})
  const [timelineData, setTimelineData] = useState<TimelinePoint[]>([])
  const [historyLog, setHistoryLog] = useState<HistoryEntry[]>([])
  const [totalDetections, setTotalDetections] = useState(0)
  const [sessionStart, setSessionStart] = useState<number | null>(null)
  const [sessionEnd, setSessionEnd] = useState<number | null>(null)
  const [sessionWarning, setSessionWarning] = useState<string | null>(null)
  const [fps, setFps] = useState(0)
  const [latency, setLatency] = useState(0)
  const [detectionCadenceMs, setDetectionCadenceMs] = useState(DETECTION_INTERVAL_MS)
  const [blinkCounts, setBlinkCounts] = useState<BlinkCounts>({ left: 0, right: 0, both: 0, total: 0 })
  const [blinkRatePerMin, setBlinkRatePerMin] = useState(0)
  const [drowsinessScore, setDrowsinessScore] = useState(0)
  const [isDrowsy, setIsDrowsy] = useState(false)

  const isDetectingRef = useRef(false)
  const rafRef = useRef<number | null>(null)
  const lastDetectionRef = useRef(0)
  const lastTimelineSampleRef = useRef(0)
  const frameCountRef = useRef(0)
  const lastFpsTimeRef = useRef(0)
  const lastEmotionRef = useRef<string | null>(null)
  const lastEmotionChangeRef = useRef(0)
  const lastConfidenceRef = useRef(0)
  const leftEyeBaselineRef = useRef(0.6)
  const rightEyeBaselineRef = useRef(0.6)
  const blinkStateRef = useRef<BlinkState>('none')
  const blinkHoldUntilRef = useRef(0)
  const lastBlinkEventStateRef = useRef<BlinkState>('none')
  const blinkTotalRef = useRef(0)
  const drowsinessEmaRef = useRef(0)
  const latencyEmaRef = useRef(DETECTION_INTERVAL_MS)
  const detectionIntervalRef = useRef(DETECTION_INTERVAL_MS)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const sessionStartRef = useRef<number | null>(null)
  const warnFiredRef = useRef(false)

  // Wait for face-api.js CDN script to load
  const waitForFaceApi = useCallback((): Promise<void> => {
    return new Promise((resolve) => {
      const check = () => {
        if (typeof faceapi !== 'undefined') resolve()
        else setTimeout(check, 100)
      }
      check()
    })
  }, [])

  // Load models
  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        await waitForFaceApi()
        if (cancelled) return

        const models = [
          { net: faceapi.nets.tinyFaceDetector, name: 'Face Detector', pct: 33 },
          { net: faceapi.nets.faceExpressionNet, name: 'Expression Recognition', pct: 66 },
          { net: faceapi.nets.faceLandmark68Net, name: 'Face Landmarks', pct: 100 },
        ]

        for (const m of models) {
          if (cancelled) return
          setLoadingMessage(`Loading ${m.name}...`)
          setLoadingProgress(m.pct - 20)
          await m.net.loadFromUri(MODEL_URL)
          setLoadingProgress(m.pct)
        }

        if (!cancelled) {
          setLoadingMessage('Models loaded')
          setModelsLoaded(true)
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load models')
          setLoadingMessage('Failed to load models. Please refresh.')
        }
      }
    }
    load()
    return () => { cancelled = true }
  }, [waitForFaceApi])

  const flushActiveEmotionToHistory = useCallback((now: number) => {
    if (!lastEmotionRef.current) return
    const duration = now - lastEmotionChangeRef.current
    const entry: HistoryEntry = {
      timestamp: new Date(lastEmotionChangeRef.current).toLocaleTimeString(),
      emotion: lastEmotionRef.current as EmotionKey,
      confidence: Math.round(lastConfidenceRef.current * 100),
      duration: formatDuration(duration),
      durationMs: duration,
    }
    setHistoryLog((prev) => [entry, ...prev])
    lastEmotionRef.current = null
  }, [])

  const runDetection = useCallback(async () => {
    const video = videoRef.current
    if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) return

    const s = settingsRef.current
    const opts = new faceapi.TinyFaceDetectorOptions({
      inputSize: INPUT_SIZE_MAP[s.modelType],
      scoreThreshold: SENSITIVITY_MAP[s.sensitivity],
    })

    const t0 = performance.now()
    const result = await faceapi.detectSingleFace(video, opts).withFaceLandmarks().withFaceExpressions()
    const lat = Math.round(performance.now() - t0)
    setLatency(lat)
    latencyEmaRef.current = (latencyEmaRef.current * (1 - LATENCY_EMA_ALPHA)) + (lat * LATENCY_EMA_ALPHA)

    if (s.adaptiveFrameRate) {
      const adaptiveInterval = Math.round(Math.max(
        DETECTION_INTERVAL_MIN_MS,
        Math.min(DETECTION_INTERVAL_MAX_MS, latencyEmaRef.current * 1.35)
      ))
      detectionIntervalRef.current = adaptiveInterval
      setDetectionCadenceMs(adaptiveInterval)
    } else {
      detectionIntervalRef.current = s.detectionIntervalMs
      setDetectionCadenceMs(s.detectionIntervalMs)
    }

    if (!result) {
      setFaceDetected(false)
      setLatestResult(null)
      lastBlinkEventStateRef.current = 'none'
      drowsinessEmaRef.current = drowsinessEmaRef.current * 0.9
      setDrowsinessScore(drowsinessEmaRef.current)
      setIsDrowsy(drowsinessEmaRef.current >= 0.58)
      flushActiveEmotionToHistory(Date.now())
      return
    }

    setFaceDetected(true)

    const expressions = result.expressions
    const sorted = Object.entries(expressions).sort((a, b) => b[1] - a[1])
    const topEmotion = sorted[0][0] as EmotionKey
    const topConfidence = sorted[0][1]

    const landmarksResult = result as typeof result & { landmarks?: faceapi.FaceLandmarks68 }
    const insights = landmarksResult.landmarks
      ? buildInsights(landmarksResult.landmarks, expressions as Record<EmotionKey, number>)
      : {
          blink: 'none' as BlinkState,
          leftEyeOpen: 0,
          rightEyeOpen: 0,
          mouthOpen: 0,
          smileScore: expressions.happy ?? 0,
          browRaise: 0,
          headTiltDeg: 0,
        }

    const now = Date.now()
    if (insights.leftEyeOpen > 0.35) {
      leftEyeBaselineRef.current = (leftEyeBaselineRef.current * 0.92) + (insights.leftEyeOpen * 0.08)
    }
    if (insights.rightEyeOpen > 0.35) {
      rightEyeBaselineRef.current = (rightEyeBaselineRef.current * 0.92) + (insights.rightEyeOpen * 0.08)
    }

    const leftClosed = insights.leftEyeOpen < Math.max(0.12, leftEyeBaselineRef.current * 0.5)
    const rightClosed = insights.rightEyeOpen < Math.max(0.12, rightEyeBaselineRef.current * 0.5)
    let blinkState: BlinkState = 'none'
    if (leftClosed && rightClosed) blinkState = 'both'
    else if (leftClosed) blinkState = 'left'
    else if (rightClosed) blinkState = 'right'

    if (blinkState !== 'none') {
      blinkStateRef.current = blinkState
      blinkHoldUntilRef.current = now + 240
    } else if (now < blinkHoldUntilRef.current) {
      blinkState = blinkStateRef.current
    } else {
      blinkStateRef.current = 'none'
    }

    const det: DetectionResult = {
      emotion: topEmotion,
      confidence: topConfidence,
      expressions: expressions as Record<EmotionKey, number>,
      faceBox: result.detection.box,
      insights: {
        ...insights,
        blink: blinkState,
      },
    }
    setLatestResult(det)

    const eyeClosure = clamp(1 - ((insights.leftEyeOpen + insights.rightEyeOpen) / 2), 0, 1)
    drowsinessEmaRef.current = (drowsinessEmaRef.current * 0.9) + (eyeClosure * 0.1)
    setDrowsinessScore(drowsinessEmaRef.current)
    setIsDrowsy(drowsinessEmaRef.current >= 0.58)

    if (blinkState !== 'none' && lastBlinkEventStateRef.current === 'none') {
      blinkTotalRef.current += 1
      setBlinkCounts((prev) => ({
        ...prev,
        [blinkState]: prev[blinkState] + 1,
        total: prev.total + 1,
      }))
      if (sessionStartRef.current) {
        const elapsedMin = Math.max((now - sessionStartRef.current) / 60000, 1 / 60)
        setBlinkRatePerMin(blinkTotalRef.current / elapsedMin)
      }
    }
    lastBlinkEventStateRef.current = blinkState

    if (topConfidence < s.minConfidence) {
      flushActiveEmotionToHistory(now)
      return
    }

    setTotalDetections((prev) => prev + 1)

    // Update emotion counts
    setEmotionCounts((prev) => ({
      ...prev,
      [topEmotion]: (prev[topEmotion] || 0) + 1,
    }))

    // Timeline sampling
    if (now - lastTimelineSampleRef.current >= TIMELINE_SAMPLE_MS) {
      lastTimelineSampleRef.current = now
      setTimelineData((prev) => [
        ...prev.slice(-(MAX_TIMELINE_POINTS - 1)),
        { time: now, emotion: topEmotion, confidence: topConfidence },
      ])
    }

    // History log (on emotion change)
    if (topEmotion !== lastEmotionRef.current) {
      flushActiveEmotionToHistory(now)
      lastEmotionRef.current = topEmotion
      lastEmotionChangeRef.current = now
    }
    lastConfidenceRef.current = topConfidence
  }, [flushActiveEmotionToHistory, videoRef])

  const detectLoop = useCallback(() => {
    rafRef.current = requestAnimationFrame(async () => {
      if (!isDetectingRef.current) return

      const now = performance.now()

      // FPS tracking
      frameCountRef.current++
      if (now - lastFpsTimeRef.current >= 1000) {
        setFps(frameCountRef.current)
        frameCountRef.current = 0
        lastFpsTimeRef.current = now
      }

      // Throttled detection
      if (now - lastDetectionRef.current >= detectionIntervalRef.current) {
        lastDetectionRef.current = now
        await runDetection()
      }

      detectLoop()
    })
  }, [runDetection])

  const startDetection = useCallback(() => {
    if (isDetectingRef.current) return
    isDetectingRef.current = true
    const now = Date.now()
    sessionStartRef.current = now
    warnFiredRef.current = false
    setIsDetecting(true)
    setSessionStart(now)
    setSessionEnd(null)
    setSessionWarning(null)
    lastFpsTimeRef.current = performance.now()
    detectionIntervalRef.current = settingsRef.current.adaptiveFrameRate
      ? DETECTION_INTERVAL_MS
      : settingsRef.current.detectionIntervalMs
    setDetectionCadenceMs(detectionIntervalRef.current)
    latencyEmaRef.current = DETECTION_INTERVAL_MS
    leftEyeBaselineRef.current = 0.6
    rightEyeBaselineRef.current = 0.6
    blinkStateRef.current = 'none'
    blinkHoldUntilRef.current = 0
    lastBlinkEventStateRef.current = 'none'
    blinkTotalRef.current = 0
    drowsinessEmaRef.current = 0
    setBlinkCounts({ left: 0, right: 0, both: 0, total: 0 })
    setBlinkRatePerMin(0)
    setDrowsinessScore(0)
    setIsDrowsy(false)
    frameCountRef.current = 0
    lastEmotionRef.current = null
    lastEmotionChangeRef.current = now
    lastTimelineSampleRef.current = 0
    detectLoop()
  }, [detectLoop])

  const stopDetection = useCallback(() => {
    isDetectingRef.current = false
    setIsDetecting(false)
    setSessionEnd(Date.now())
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    flushActiveEmotionToHistory(Date.now())
  }, [flushActiveEmotionToHistory])

  // Session timeout — checked via interval to avoid stale closure in rAF loop
  useEffect(() => {
    if (!isDetecting || !sessionStart) return
    const id = setInterval(() => {
      const elapsed = Date.now() - sessionStart
      if (elapsed >= SESSION_MAX_MS) {
        setSessionWarning('Session ended — 10 minute limit reached. Start a new session to continue.')
        stopDetection()
      } else if (elapsed >= SESSION_WARN_MS && !warnFiredRef.current) {
        warnFiredRef.current = true
        setSessionWarning('Halfway through session — auto-pause in 5 minutes.')
      }
    }, 1000)
    return () => clearInterval(id)
  }, [isDetecting, sessionStart, stopDetection])

  const resetSession = useCallback(() => {
    const fresh: Record<string, number> = {}
    ALL_EMOTIONS.forEach((e) => { fresh[e] = 0 })
    setEmotionCounts(fresh)
    setTimelineData([])
    setHistoryLog([])
    setTotalDetections(0)
    setSessionStart(null)
    setSessionEnd(null)
    setSessionWarning(null)
    setLatestResult(null)
    setFaceDetected(false)
    setDetectionCadenceMs(DETECTION_INTERVAL_MS)
    sessionStartRef.current = null
    warnFiredRef.current = false
    lastEmotionRef.current = null
    leftEyeBaselineRef.current = 0.6
    rightEyeBaselineRef.current = 0.6
    blinkStateRef.current = 'none'
    blinkHoldUntilRef.current = 0
    lastBlinkEventStateRef.current = 'none'
    blinkTotalRef.current = 0
    drowsinessEmaRef.current = 0
    setBlinkCounts({ left: 0, right: 0, both: 0, total: 0 })
    setBlinkRatePerMin(0)
    setDrowsinessScore(0)
    setIsDrowsy(false)
  }, [])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      isDetectingRef.current = false
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    }
  }, [])

  return {
    modelsLoaded,
    loadingProgress,
    loadingMessage,
    loadError,
    latestResult,
    faceDetected,
    isDetecting,
    emotionCounts,
    timelineData,
    historyLog,
    totalDetections,
    sessionStart,
    sessionEnd,
    sessionWarning,
    fps,
    latency,
    detectionCadenceMs,
    blinkCounts,
    blinkRatePerMin,
    drowsinessScore,
    isDrowsy,
    startDetection,
    stopDetection,
    resetSession,
  }
}
