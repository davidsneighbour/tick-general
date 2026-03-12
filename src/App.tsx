import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';

type TickKind = 'primary' | 'secondary' | 'break' | 'start' | 'end';

type AudioChoice = 'beep-low' | 'beep-mid' | 'beep-high' | 'custom' | 'none';

type IndicatorConfig = {
  soundEnabled: boolean;
  flashEnabled: boolean;
  sound: AudioChoice;
  customSoundName: string | null;
  customSoundUrl: string | null;
};

type Preset = {
  id: string;
  name: string;
  secondaryTicks: number;
  rounds: number;
  breakSeconds: number;
  repetitions: number;
  tickDurationMs: number;
  primary: IndicatorConfig;
  secondary: IndicatorConfig;
  startEndEnabled: boolean;
  startSound: AudioChoice;
  endSound: AudioChoice;
  startCustomSoundName: string | null;
  startCustomSoundUrl: string | null;
  endCustomSoundName: string | null;
  endCustomSoundUrl: string | null;
};

type TimerState = 'idle' | 'running' | 'paused' | 'finished';

type Phase = 'round' | 'break' | 'finished';

type TimelineStep = {
  kind: TickKind;
  label: string;
  repetition: number;
  round: number;
  indexInRound: number;
};

type RuntimeSnapshot = {
  state: TimerState;
  phase: Phase;
  repetition: number;
  round: number;
  secondInRound: number;
  breakRemaining: number;
  totalTimelineSteps: number;
  completedTimelineSteps: number;
  lastStep: TimelineStep | null;
  message: string;
};

const STORAGE_KEY = 'tick-metronome-presets-v1';
const ACTIVE_PRESET_KEY = 'tick-metronome-active-preset-v1';

const defaultIndicator = (
  sound: AudioChoice,
  options?: Partial<Pick<IndicatorConfig, 'soundEnabled' | 'flashEnabled'>>,
): IndicatorConfig => ({
  soundEnabled: options?.soundEnabled ?? true,
  flashEnabled: options?.flashEnabled ?? true,
  sound,
  customSoundName: null,
  customSoundUrl: null,
});

const defaultPreset = (): Preset => ({
  id: crypto.randomUUID(),
  name: 'Fitness timer',
  secondaryTicks: 9,
  rounds: 4,
  breakSeconds: 10,
  repetitions: 3,
  tickDurationMs: 1000,
  primary: defaultIndicator('beep-high'),
  secondary: defaultIndicator('beep-mid', { flashEnabled: false }),
  startEndEnabled: true,
  startSound: 'beep-high',
  endSound: 'beep-low',
  startCustomSoundName: null,
  startCustomSoundUrl: null,
  endCustomSoundName: null,
  endCustomSoundUrl: null,
});

const starterPresets = (): Preset[] => [
  defaultPreset(),
  {
    id: crypto.randomUUID(),
    name: 'Tomato timer',
    secondaryTicks: 1499,
    rounds: 1,
    breakSeconds: 300,
    repetitions: 4,
    tickDurationMs: 1000,
    primary: defaultIndicator('beep-high', { flashEnabled: true }),
    secondary: defaultIndicator('none', { soundEnabled: false, flashEnabled: false }),
    startEndEnabled: true,
    startSound: 'beep-high',
    endSound: 'beep-low',
    startCustomSoundName: null,
    startCustomSoundUrl: null,
    endCustomSoundName: null,
    endCustomSoundUrl: null,
  },
];

const clonePreset = (preset: Preset): Preset => structuredClone(preset);

const readStoredPresets = (): Preset[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);

    if (raw === null) {
      const defaults = starterPresets();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(defaults));
      localStorage.setItem(ACTIVE_PRESET_KEY, defaults[0]?.id ?? '');
      return defaults;
    }

    const parsed = JSON.parse(raw) as unknown;

    if (!Array.isArray(parsed) || parsed.length === 0) {
      return starterPresets();
    }

    return parsed as Preset[];
  } catch (error: unknown) {
    console.error('Failed to read presets from localStorage.', error);
    return starterPresets();
  }
};

const saveStoredPresets = (presets: Preset[]): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(presets));
  } catch (error: unknown) {
    console.error('Failed to save presets to localStorage.', error);
  }
};

const persistActivePresetId = (presetId: string): void => {
  try {
    localStorage.setItem(ACTIVE_PRESET_KEY, presetId);
  } catch (error: unknown) {
    console.error('Failed to save active preset.', error);
  }
};

const readActivePresetId = (): string | null => {
  try {
    return localStorage.getItem(ACTIVE_PRESET_KEY);
  } catch (error: unknown) {
    console.error('Failed to read active preset.', error);
    return null;
  }
};

const getTotalTimelineSteps = (preset: Preset): number => {
  const roundSteps = (preset.secondaryTicks + 1) * preset.rounds;
  const breakSteps = preset.breakSeconds > 0 && preset.repetitions > 1 ? preset.repetitions - 1 : 0;

  return 2 + roundSteps * preset.repetitions + breakSteps;
};

const createInitialRuntime = (preset: Preset): RuntimeSnapshot => ({
  state: 'idle',
  phase: 'round',
  repetition: 1,
  round: 1,
  secondInRound: 0,
  breakRemaining: preset.breakSeconds,
  totalTimelineSteps: getTotalTimelineSteps(preset),
  completedTimelineSteps: 0,
  lastStep: null,
  message: 'Ready',
});

const formatSeconds = (seconds: number): string => {
  const safeSeconds = Math.max(0, seconds);
  const minutes = Math.floor(safeSeconds / 60)
    .toString()
    .padStart(2, '0');
  const remainder = (safeSeconds % 60).toString().padStart(2, '0');

  return `${minutes}:${remainder}`;
};

const getRemainingSessionSeconds = (preset: Preset, runtime: RuntimeSnapshot): number => {
  const currentRepetitionOffset = runtime.repetition - 1;
  const currentRoundOffset = runtime.round - 1;
  const roundLength = preset.secondaryTicks + 1;

  let elapsed = 0;
  elapsed += currentRepetitionOffset * (preset.rounds * roundLength + preset.breakSeconds);
  elapsed += currentRoundOffset * roundLength;

  if (runtime.phase === 'round') {
    elapsed += runtime.secondInRound;
  }

  if (runtime.phase === 'break') {
    elapsed += preset.rounds * roundLength + (preset.breakSeconds - runtime.breakRemaining);
  }

  const total = preset.repetitions * preset.rounds * roundLength + preset.breakSeconds * (preset.repetitions - 1);

  return Math.max(total - elapsed, 0);
};

const useAudioEngine = () => {
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioMapRef = useRef<Map<string, HTMLAudioElement>>(new Map());

  const ensureContext = async (): Promise<AudioContext | null> => {
    try {
      if (audioContextRef.current === null) {
        audioContextRef.current = new AudioContext();
      }

      if (audioContextRef.current.state === 'suspended') {
        await audioContextRef.current.resume();
      }

      return audioContextRef.current;
    } catch (error: unknown) {
      console.error('Failed to initialize or resume AudioContext.', error);
      return null;
    }
  };

  const playOscillator = async (frequency: number, durationMs: number): Promise<void> => {
    const context = await ensureContext();

    if (context === null) {
      return;
    }

    const oscillator = context.createOscillator();
    const gain = context.createGain();

    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.2, context.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + durationMs / 1000);

    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + durationMs / 1000 + 0.02);
  };

  const playCustomAudio = async (url: string): Promise<void> => {
    try {
      let audio = audioMapRef.current.get(url);

      if (audio === undefined) {
        audio = new Audio(url);
        audio.preload = 'auto';
        audioMapRef.current.set(url, audio);
      }

      audio.currentTime = 0;
      await audio.play();
    } catch (error: unknown) {
      console.error('Failed to play custom audio.', error);
    }
  };

  const playSound = async (choice: AudioChoice, customUrl: string | null): Promise<void> => {
    switch (choice) {
      case 'beep-low':
        await playOscillator(320, 130);
        break;
      case 'beep-mid':
        await playOscillator(640, 110);
        break;
      case 'beep-high':
        await playOscillator(960, 140);
        break;
      case 'custom':
        if (customUrl !== null) {
          await playCustomAudio(customUrl);
        }
        break;
      case 'none':
        break;
      default:
        console.error('Unknown audio choice.', choice);
    }
  };

  return { ensureContext, playSound };
};

const getPrimaryLabel = (runtime: RuntimeSnapshot): string =>
  `Rep ${runtime.repetition} / ${runtime.round} / primary`;

const getSecondaryLabel = (runtime: RuntimeSnapshot): string =>
  `Rep ${runtime.repetition} / ${runtime.round} / secondary ${runtime.secondInRound}`;

const clampPositiveInt = (value: number, fallback: number): number => {
  if (!Number.isFinite(value) || value < 0) {
    return fallback;
  }

  return Math.floor(value);
};

const updatePresetNumber = <K extends keyof Preset>(preset: Preset, key: K, value: number): Preset => ({
  ...preset,
  [key]: clampPositiveInt(value, preset[key] as number),
});

const updateIndicator = (
  preset: Preset,
  key: 'primary' | 'secondary',
  next: Partial<IndicatorConfig>,
): Preset => ({
  ...preset,
  [key]: {
    ...preset[key],
    ...next,
  },
});

const getIndicatorForStep = (
  preset: Preset,
  kind: TickKind,
): { soundEnabled: boolean; flashEnabled: boolean; sound: AudioChoice; customUrl: string | null } | null => {
  switch (kind) {
    case 'primary':
      return {
        soundEnabled: preset.primary.soundEnabled,
        flashEnabled: preset.primary.flashEnabled,
        sound: preset.primary.sound,
        customUrl: preset.primary.customSoundUrl,
      };
    case 'secondary':
      return {
        soundEnabled: preset.secondary.soundEnabled,
        flashEnabled: preset.secondary.flashEnabled,
        sound: preset.secondary.sound,
        customUrl: preset.secondary.customSoundUrl,
      };
    case 'start':
      return {
        soundEnabled: preset.startEndEnabled,
        flashEnabled: false,
        sound: preset.startSound,
        customUrl: preset.startCustomSoundUrl,
      };
    case 'end':
      return {
        soundEnabled: preset.startEndEnabled,
        flashEnabled: false,
        sound: preset.endSound,
        customUrl: preset.endCustomSoundUrl,
      };
    case 'break':
      return null;
    default:
      return null;
  }
};

export function App() {
  const [presets, setPresets] = useState<Preset[]>(() => readStoredPresets());
  const [activePresetId, setActivePresetId] = useState<string>(() => {
    const stored = readActivePresetId();
    const initialPresets = readStoredPresets();
    return stored ?? initialPresets[0]?.id ?? '';
  });
  const [runtime, setRuntime] = useState<RuntimeSnapshot>(() => {
    const initialPresets = readStoredPresets();
    return createInitialRuntime(initialPresets[0] ?? defaultPreset());
  });
  const [flashMode, setFlashMode] = useState<'none' | 'primary' | 'secondary'>('none');
  const [statusMessage, setStatusMessage] = useState<string>('Audio is idle until you press Start.');
  const [wakeLockEnabled, setWakeLockEnabled] = useState<boolean>(false);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const intervalRef = useRef<number | null>(null);
  const audio = useAudioEngine();

  const activePreset = useMemo(() => {
    const matched = presets.find((preset) => preset.id === activePresetId);
    return matched ?? presets[0] ?? defaultPreset();
  }, [activePresetId, presets]);

  const sessionRemaining = useMemo(
    () => getRemainingSessionSeconds(activePreset, runtime),
    [activePreset, runtime],
  );

  useEffect(() => {
    saveStoredPresets(presets);
  }, [presets]);

  useEffect(() => {
    persistActivePresetId(activePresetId);
  }, [activePresetId]);

  useEffect(() => {
    setRuntime(createInitialRuntime(activePreset));
  }, [activePreset]);

  useEffect(() => {
    return () => {
      if (intervalRef.current !== null) {
        window.clearInterval(intervalRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (flashMode === 'none') {
      return undefined;
    }

    const timeout = window.setTimeout(() => {
      setFlashMode('none');
    }, 180);

    return () => {
      window.clearTimeout(timeout);
    };
  }, [flashMode]);

  const requestWakeLock = async (): Promise<void> => {
    if (navigator.wakeLock === undefined) {
      setStatusMessage('Wake Lock API is not available in this browser context.');
      return;
    }

    try {
      wakeLockRef.current = await navigator.wakeLock.request('screen');
      setWakeLockEnabled(true);
    } catch (error: unknown) {
      console.error('Failed to acquire wake lock.', error);
      setStatusMessage('Could not keep the screen awake.');
    }
  };

  const releaseWakeLock = async (): Promise<void> => {
    try {
      if (wakeLockRef.current !== null) {
        await wakeLockRef.current.release();
        wakeLockRef.current = null;
      }
      setWakeLockEnabled(false);
    } catch (error: unknown) {
      console.error('Failed to release wake lock.', error);
    }
  };

  const triggerStepEffects = async (step: TimelineStep): Promise<void> => {
    const indicator = getIndicatorForStep(activePreset, step.kind);

    if (indicator?.flashEnabled === true) {
      setFlashMode(step.kind === 'primary' ? 'primary' : 'secondary');
    }

    if (indicator?.soundEnabled === true) {
      await audio.playSound(indicator.sound, indicator.customUrl);
    }
  };

  const stopTimer = async (message: string, finalState: TimerState): Promise<void> => {
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }

    await releaseWakeLock();

    setRuntime((previous) => ({
      ...previous,
      state: finalState,
      phase: finalState === 'finished' ? 'finished' : previous.phase,
      message,
    }));
    setStatusMessage(message);
  };

  const advance = async (): Promise<void> => {
    setRuntime((previous) => {
      if (previous.state !== 'running') {
        return previous;
      }

      const next = structuredClone(previous);

      if (next.completedTimelineSteps === 0 && next.lastStep === null) {
        const startStep: TimelineStep = {
          kind: 'start',
          label: 'Session start',
          repetition: next.repetition,
          round: next.round,
          indexInRound: 0,
        };
        void triggerStepEffects(startStep);
        next.completedTimelineSteps += 1;
        next.lastStep = startStep;
        next.message = 'Session started';
        return next;
      }

      if (next.phase === 'round') {
        if (next.secondInRound === 0) {
          const primaryStep: TimelineStep = {
            kind: 'primary',
            label: getPrimaryLabel(next),
            repetition: next.repetition,
            round: next.round,
            indexInRound: 0,
          };
          void triggerStepEffects(primaryStep);
          next.secondInRound = 1;
          next.completedTimelineSteps += 1;
          next.lastStep = primaryStep;
          next.message = primaryStep.label;
          return next;
        }

        if (next.secondInRound <= activePreset.secondaryTicks) {
          const secondaryStep: TimelineStep = {
            kind: 'secondary',
            label: getSecondaryLabel(next),
            repetition: next.repetition,
            round: next.round,
            indexInRound: next.secondInRound,
          };
          void triggerStepEffects(secondaryStep);
          next.secondInRound += 1;
          next.completedTimelineSteps += 1;
          next.lastStep = secondaryStep;
          next.message = secondaryStep.label;
          return next;
        }

        if (next.round < activePreset.rounds) {
          next.round += 1;
          next.secondInRound = 0;
          next.message = `Move to round ${next.round}`;
          return next;
        }

        if (next.repetition < activePreset.repetitions) {
          if (activePreset.breakSeconds > 0) {
            next.phase = 'break';
            next.breakRemaining = activePreset.breakSeconds;
            next.message = `Break ${formatSeconds(next.breakRemaining)}`;
            return next;
          }

          next.repetition += 1;
          next.round = 1;
          next.secondInRound = 0;
          next.message = `Move to repetition ${next.repetition}`;
          return next;
        }

        const endStep: TimelineStep = {
          kind: 'end',
          label: 'Session complete',
          repetition: next.repetition,
          round: next.round,
          indexInRound: 0,
        };
        void triggerStepEffects(endStep);
        next.phase = 'finished';
        next.state = 'finished';
        next.completedTimelineSteps = next.totalTimelineSteps;
        next.lastStep = endStep;
        next.message = endStep.label;
        void stopTimer('Session complete', 'finished');
        return next;
      }

      if (next.phase === 'break') {
        if (next.breakRemaining > 1) {
          next.breakRemaining -= 1;
          next.message = `Break ${formatSeconds(next.breakRemaining)}`;
          return next;
        }

        const breakStep: TimelineStep = {
          kind: 'break',
          label: 'Break finished',
          repetition: next.repetition,
          round: next.round,
          indexInRound: 0,
        };
        next.completedTimelineSteps += 1;
        next.lastStep = breakStep;
        next.repetition += 1;
        next.round = 1;
        next.secondInRound = 0;
        next.phase = 'round';
        next.breakRemaining = activePreset.breakSeconds;
        next.message = `Move to repetition ${next.repetition}`;
        return next;
      }

      return next;
    });
  };

  const startTimer = async (): Promise<void> => {
    try {
      await audio.ensureContext();
      await requestWakeLock();

      if (intervalRef.current !== null) {
        window.clearInterval(intervalRef.current);
      }

      setRuntime((previous) => ({
        ...createInitialRuntime(activePreset),
        state: 'running',
        message: 'Starting session',
      }));
      setStatusMessage('Session running');
      intervalRef.current = window.setInterval(() => {
        void advance();
      }, activePreset.tickDurationMs);
    } catch (error: unknown) {
      console.error('Failed to start timer.', error);
      setStatusMessage('Failed to start timer. Check console for details.');
    }
  };

  const pauseTimer = async (): Promise<void> => {
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    await releaseWakeLock();
    setRuntime((previous) => ({ ...previous, state: 'paused', message: 'Paused' }));
    setStatusMessage('Timer paused');
  };

  const resumeTimer = async (): Promise<void> => {
    try {
      await audio.ensureContext();
      await requestWakeLock();

      if (intervalRef.current !== null) {
        window.clearInterval(intervalRef.current);
      }

      setRuntime((previous) => ({ ...previous, state: 'running', message: 'Resumed' }));
      intervalRef.current = window.setInterval(() => {
        void advance();
      }, activePreset.tickDurationMs);
      setStatusMessage('Timer resumed');
    } catch (error: unknown) {
      console.error('Failed to resume timer.', error);
      setStatusMessage('Failed to resume timer. Check console for details.');
    }
  };

  const resetTimer = async (): Promise<void> => {
    await stopTimer('Reset to ready state', 'idle');
    setRuntime(createInitialRuntime(activePreset));
  };

  const updateActivePreset = (nextPreset: Preset): void => {
    setPresets((previous) =>
      previous.map((preset) => (preset.id === nextPreset.id ? clonePreset(nextPreset) : preset)),
    );
  };

  const duplicatePreset = (): void => {
    const duplicate = clonePreset(activePreset);
    duplicate.id = crypto.randomUUID();
    duplicate.name = `${activePreset.name} copy`;
    setPresets((previous) => [...previous, duplicate]);
    setActivePresetId(duplicate.id);
  };

  const createPreset = (): void => {
    const preset = defaultPreset();
    preset.name = 'New preset';
    setPresets((previous) => [...previous, preset]);
    setActivePresetId(preset.id);
  };

  const deletePreset = (): void => {
    if (presets.length <= 1) {
      setStatusMessage('At least one preset must remain.');
      return;
    }

    const filtered = presets.filter((preset) => preset.id !== activePreset.id);
    setPresets(filtered);
    setActivePresetId(filtered[0]?.id ?? '');
  };

  const handleAudioUpload = (
    event: ChangeEvent<HTMLInputElement>,
    target: 'primary' | 'secondary' | 'start' | 'end',
  ): void => {
    const file = event.target.files?.[0];

    if (file === undefined) {
      return;
    }

    const objectUrl = URL.createObjectURL(file);

    switch (target) {
      case 'primary':
        updateActivePreset(
          updateIndicator(activePreset, 'primary', {
            sound: 'custom',
            customSoundName: file.name,
            customSoundUrl: objectUrl,
          }),
        );
        break;
      case 'secondary':
        updateActivePreset(
          updateIndicator(activePreset, 'secondary', {
            sound: 'custom',
            customSoundName: file.name,
            customSoundUrl: objectUrl,
          }),
        );
        break;
      case 'start':
        updateActivePreset({
          ...activePreset,
          startSound: 'custom',
          startCustomSoundName: file.name,
          startCustomSoundUrl: objectUrl,
        });
        break;
      case 'end':
        updateActivePreset({
          ...activePreset,
          endSound: 'custom',
          endCustomSoundName: file.name,
          endCustomSoundUrl: objectUrl,
        });
        break;
      default:
        console.error('Unhandled audio upload target.', target);
    }
  };

  const progressPercent =
    runtime.totalTimelineSteps === 0
      ? 0
      : Math.round((runtime.completedTimelineSteps / runtime.totalTimelineSteps) * 100);

  return (
    <main
      className={[
        'min-h-screen bg-slate-950 text-slate-100 transition-colors',
        flashMode === 'primary' ? 'flash-primary' : '',
        flashMode === 'secondary' ? 'flash-secondary' : '',
      ].join(' ')}
    >
      <div className='mx-auto flex min-h-screen max-w-7xl flex-col gap-6 p-6'>
        <header className='rounded-3xl border border-slate-800 bg-slate-900/80 p-6 shadow-2xl shadow-slate-950/40'>
          <p className='text-sm uppercase tracking-[0.2em] text-emerald-300'>Tick metronome</p>
          <h1 className='mt-2 text-3xl font-semibold'>Repeated process timer</h1>
          <p className='mt-3 max-w-3xl text-sm text-slate-300'>
            Primary ticks, secondary ticks, configurable breaks, saved presets, optional sound,
            optional flash, and Chrome-first Web API support.
          </p>
        </header>

        <section className='grid gap-6 lg:grid-cols-[1.2fr_0.8fr]'>
          <div className='space-y-6'>
            <div className='rounded-3xl border border-slate-800 bg-slate-900 p-6'>
              <div className='flex flex-col gap-4 md:flex-row md:items-end md:justify-between'>
                <div>
                  <p className='text-sm text-slate-400'>Preset</p>
                  <select
                    className='mt-2 w-full rounded-2xl border border-slate-700 bg-slate-950 px-4 py-3 md:min-w-80'
                    value={activePreset.id}
                    onChange={(event) => {
                      setActivePresetId(event.target.value);
                    }}
                  >
                    {presets.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className='flex flex-wrap gap-3'>
                  <button className='rounded-2xl bg-slate-800 px-4 py-3' onClick={createPreset}>
                    New
                  </button>
                  <button className='rounded-2xl bg-slate-800 px-4 py-3' onClick={duplicatePreset}>
                    Duplicate
                  </button>
                  <button className='rounded-2xl bg-rose-900/60 px-4 py-3' onClick={deletePreset}>
                    Delete
                  </button>
                </div>
              </div>
            </div>

            <div className='grid gap-6 xl:grid-cols-2'>
              <section className='rounded-3xl border border-slate-800 bg-slate-900 p-6'>
                <h2 className='text-xl font-semibold'>Quick config</h2>
                <div className='mt-4 grid gap-4'>
                  <Toggle
                    label='Primary sound'
                    checked={activePreset.primary.soundEnabled}
                    onChange={(checked) => {
                      updateActivePreset(updateIndicator(activePreset, 'primary', { soundEnabled: checked }));
                    }}
                  />
                  <Toggle
                    label='Primary flash'
                    checked={activePreset.primary.flashEnabled}
                    onChange={(checked) => {
                      updateActivePreset(updateIndicator(activePreset, 'primary', { flashEnabled: checked }));
                    }}
                  />
                  <Toggle
                    label='Secondary sound'
                    checked={activePreset.secondary.soundEnabled}
                    onChange={(checked) => {
                      updateActivePreset(updateIndicator(activePreset, 'secondary', { soundEnabled: checked }));
                    }}
                  />
                  <Toggle
                    label='Secondary flash'
                    checked={activePreset.secondary.flashEnabled}
                    onChange={(checked) => {
                      updateActivePreset(updateIndicator(activePreset, 'secondary', { flashEnabled: checked }));
                    }}
                  />
                </div>
              </section>

              <section className='rounded-3xl border border-slate-800 bg-slate-900 p-6'>
                <h2 className='text-xl font-semibold'>Live status</h2>
                <div className='mt-4 grid gap-4 text-sm text-slate-300'>
                  <StatRow label='State' value={runtime.state} />
                  <StatRow label='Phase' value={runtime.phase} />
                  <StatRow
                    label='Position'
                    value={`Repetition ${runtime.repetition}, round ${runtime.round}`}
                  />
                  <StatRow label='Time left' value={formatSeconds(sessionRemaining)} />
                  <StatRow label='Wake lock' value={wakeLockEnabled ? 'enabled' : 'disabled'} />
                  <StatRow label='Message' value={runtime.message} />
                </div>
                <div className='mt-5 h-3 overflow-hidden rounded-full bg-slate-800'>
                  <div
                    className='h-full rounded-full bg-emerald-400 transition-all'
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
                <p className='mt-2 text-xs text-slate-400'>{progressPercent}% complete</p>
              </section>
            </div>

            <section className='rounded-3xl border border-slate-800 bg-slate-900 p-6'>
              <h2 className='text-xl font-semibold'>Session controls</h2>
              <div className='mt-4 flex flex-wrap gap-3'>
                <button
                  className='rounded-2xl bg-emerald-600 px-5 py-3 font-medium text-slate-950'
                  onClick={() => {
                    void startTimer();
                  }}
                >
                  Start
                </button>
                <button
                  className='rounded-2xl bg-amber-500 px-5 py-3 font-medium text-slate-950'
                  onClick={() => {
                    void pauseTimer();
                  }}
                  disabled={runtime.state !== 'running'}
                >
                  Pause
                </button>
                <button
                  className='rounded-2xl bg-sky-500 px-5 py-3 font-medium text-slate-950'
                  onClick={() => {
                    void resumeTimer();
                  }}
                  disabled={runtime.state !== 'paused'}
                >
                  Resume
                </button>
                <button
                  className='rounded-2xl bg-slate-700 px-5 py-3 font-medium'
                  onClick={() => {
                    void resetTimer();
                  }}
                >
                  Reset
                </button>
              </div>
              <p className='mt-4 text-sm text-slate-400'>{statusMessage}</p>
            </section>

            <section className='rounded-3xl border border-slate-800 bg-slate-900 p-6'>
              <h2 className='text-xl font-semibold'>Configuration</h2>
              <div className='mt-4 grid gap-5 xl:grid-cols-2'>
                <TextField
                  label='Preset name'
                  value={activePreset.name}
                  onChange={(value) => {
                    updateActivePreset({ ...activePreset, name: value });
                  }}
                />
                <NumberField
                  label='Tick duration in milliseconds'
                  min={250}
                  step={50}
                  value={activePreset.tickDurationMs}
                  onChange={(value) => {
                    updateActivePreset({
                      ...activePreset,
                      tickDurationMs: Math.max(250, clampPositiveInt(value, 1000)),
                    });
                  }}
                />
                <NumberField
                  label='Secondary ticks per round'
                  min={0}
                  value={activePreset.secondaryTicks}
                  onChange={(value) => {
                    updateActivePreset(updatePresetNumber(activePreset, 'secondaryTicks', value));
                  }}
                />
                <NumberField
                  label='Rounds per repetition'
                  min={1}
                  value={activePreset.rounds}
                  onChange={(value) => {
                    updateActivePreset({ ...activePreset, rounds: Math.max(1, clampPositiveInt(value, 1)) });
                  }}
                />
                <NumberField
                  label='Break in seconds'
                  min={0}
                  value={activePreset.breakSeconds}
                  onChange={(value) => {
                    updateActivePreset(updatePresetNumber(activePreset, 'breakSeconds', value));
                  }}
                />
                <NumberField
                  label='Repetitions'
                  min={1}
                  value={activePreset.repetitions}
                  onChange={(value) => {
                    updateActivePreset({
                      ...activePreset,
                      repetitions: Math.max(1, clampPositiveInt(value, 1)),
                    });
                  }}
                />
              </div>
            </section>
          </div>

          <div className='space-y-6'>
            <section className='rounded-3xl border border-slate-800 bg-slate-900 p-6'>
              <h2 className='text-xl font-semibold'>Audio and flash mapping</h2>
              <div className='mt-5 grid gap-5'>
                <AudioBlock
                  title='Primary tick'
                  indicator={activePreset.primary}
                  onSoundChange={(sound) => {
                    updateActivePreset(updateIndicator(activePreset, 'primary', { sound }));
                  }}
                  onUpload={(event) => {
                    handleAudioUpload(event, 'primary');
                  }}
                />
                <AudioBlock
                  title='Secondary tick'
                  indicator={activePreset.secondary}
                  onSoundChange={(sound) => {
                    updateActivePreset(updateIndicator(activePreset, 'secondary', { sound }));
                  }}
                  onUpload={(event) => {
                    handleAudioUpload(event, 'secondary');
                  }}
                />
              </div>
            </section>

            <section className='rounded-3xl border border-slate-800 bg-slate-900 p-6'>
              <div className='flex items-center justify-between gap-4'>
                <h2 className='text-xl font-semibold'>Start and end indicators</h2>
                <Toggle
                  label='Enable'
                  checked={activePreset.startEndEnabled}
                  onChange={(checked) => {
                    updateActivePreset({ ...activePreset, startEndEnabled: checked });
                  }}
                />
              </div>
              <div className='mt-5 grid gap-5'>
                <StandaloneAudioBlock
                  title='Start sound'
                  sound={activePreset.startSound}
                  customName={activePreset.startCustomSoundName}
                  onSoundChange={(sound) => {
                    updateActivePreset({ ...activePreset, startSound: sound });
                  }}
                  onUpload={(event) => {
                    handleAudioUpload(event, 'start');
                  }}
                />
                <StandaloneAudioBlock
                  title='End sound'
                  sound={activePreset.endSound}
                  customName={activePreset.endCustomSoundName}
                  onSoundChange={(sound) => {
                    updateActivePreset({ ...activePreset, endSound: sound });
                  }}
                  onUpload={(event) => {
                    handleAudioUpload(event, 'end');
                  }}
                />
              </div>
            </section>

            <section className='rounded-3xl border border-slate-800 bg-slate-900 p-6'>
              <h2 className='text-xl font-semibold'>Expected pattern</h2>
              <div className='mt-4 space-y-3 text-sm text-slate-300'>
                <PatternLine label='Round unit'>
                  Primary tick + {activePreset.secondaryTicks} secondary ticks
                </PatternLine>
                <PatternLine label='Repetition'>
                  {activePreset.rounds} rounds, then {activePreset.breakSeconds} seconds break
                </PatternLine>
                <PatternLine label='Session'>
                  {activePreset.repetitions} repetitions in total
                </PatternLine>
                <PatternLine label='Total session time'>
                  {formatSeconds(
                    activePreset.repetitions * activePreset.rounds * (activePreset.secondaryTicks + 1) +
                      activePreset.breakSeconds * (activePreset.repetitions - 1),
                  )}
                </PatternLine>
              </div>
            </section>
          </div>
        </section>
      </div>
    </main>
  );
}

type ToggleProps = {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
};

function Toggle({ label, checked, onChange }: ToggleProps) {
  return (
    <label className='flex items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-950 px-4 py-3'>
      <span className='text-sm text-slate-200'>{label}</span>
      <button
        type='button'
        aria-pressed={checked}
        className={`relative h-7 w-14 rounded-full transition ${checked ? 'bg-emerald-400' : 'bg-slate-700'}`}
        onClick={() => {
          onChange(!checked);
        }}
      >
        <span
          className={`absolute top-1 h-5 w-5 rounded-full bg-slate-950 transition ${checked ? 'left-8' : 'left-1'}`}
        />
      </button>
    </label>
  );
}

type StatRowProps = {
  label: string;
  value: string;
};

function StatRow({ label, value }: StatRowProps) {
  return (
    <div className='flex items-start justify-between gap-4 border-b border-slate-800 pb-2'>
      <span className='text-slate-400'>{label}</span>
      <span className='text-right text-slate-100'>{value}</span>
    </div>
  );
}

type TextFieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
};

function TextField({ label, value, onChange }: TextFieldProps) {
  return (
    <label className='grid gap-2'>
      <span className='text-sm text-slate-300'>{label}</span>
      <input
        className='rounded-2xl border border-slate-700 bg-slate-950 px-4 py-3'
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </label>
  );
}

type NumberFieldProps = {
  label: string;
  value: number;
  min?: number;
  step?: number;
  onChange: (value: number) => void;
};

function NumberField({ label, value, min, step, onChange }: NumberFieldProps) {
  return (
    <label className='grid gap-2'>
      <span className='text-sm text-slate-300'>{label}</span>
      <input
        className='rounded-2xl border border-slate-700 bg-slate-950 px-4 py-3'
        type='number'
        min={min}
        step={step}
        value={value}
        onChange={(event) => {
          onChange(Number(event.target.value));
        }}
      />
    </label>
  );
}

type AudioBlockProps = {
  title: string;
  indicator: IndicatorConfig;
  onSoundChange: (sound: AudioChoice) => void;
  onUpload: (event: ChangeEvent<HTMLInputElement>) => void;
};

function AudioBlock({ title, indicator, onSoundChange, onUpload }: AudioBlockProps) {
  return (
    <div className='rounded-2xl border border-slate-800 bg-slate-950 p-4'>
      <p className='font-medium'>{title}</p>
      <label className='mt-3 grid gap-2'>
        <span className='text-sm text-slate-300'>Sound</span>
        <select
          className='rounded-2xl border border-slate-700 bg-slate-950 px-4 py-3'
          value={indicator.sound}
          onChange={(event) => {
            onSoundChange(event.target.value as AudioChoice);
          }}
        >
          <option value='beep-low'>Built-in beep low</option>
          <option value='beep-mid'>Built-in beep mid</option>
          <option value='beep-high'>Built-in beep high</option>
          <option value='none'>None</option>
          <option value='custom'>Custom file</option>
        </select>
      </label>
      <label className='mt-3 grid gap-2'>
        <span className='text-sm text-slate-300'>Custom file</span>
        <input
          className='rounded-2xl border border-slate-700 bg-slate-950 px-4 py-3'
          type='file'
          accept='audio/*'
          onChange={onUpload}
        />
      </label>
      <p className='mt-2 text-xs text-slate-400'>
        {indicator.customSoundName === null ? 'No custom file selected' : indicator.customSoundName}
      </p>
    </div>
  );
}

type StandaloneAudioBlockProps = {
  title: string;
  sound: AudioChoice;
  customName: string | null;
  onSoundChange: (sound: AudioChoice) => void;
  onUpload: (event: ChangeEvent<HTMLInputElement>) => void;
};

function StandaloneAudioBlock({
  title,
  sound,
  customName,
  onSoundChange,
  onUpload,
}: StandaloneAudioBlockProps) {
  return (
    <div className='rounded-2xl border border-slate-800 bg-slate-950 p-4'>
      <p className='font-medium'>{title}</p>
      <label className='mt-3 grid gap-2'>
        <span className='text-sm text-slate-300'>Sound</span>
        <select
          className='rounded-2xl border border-slate-700 bg-slate-950 px-4 py-3'
          value={sound}
          onChange={(event) => {
            onSoundChange(event.target.value as AudioChoice);
          }}
        >
          <option value='beep-low'>Built-in beep low</option>
          <option value='beep-mid'>Built-in beep mid</option>
          <option value='beep-high'>Built-in beep high</option>
          <option value='none'>None</option>
          <option value='custom'>Custom file</option>
        </select>
      </label>
      <label className='mt-3 grid gap-2'>
        <span className='text-sm text-slate-300'>Custom file</span>
        <input
          className='rounded-2xl border border-slate-700 bg-slate-950 px-4 py-3'
          type='file'
          accept='audio/*'
          onChange={onUpload}
        />
      </label>
      <p className='mt-2 text-xs text-slate-400'>
        {customName === null ? 'No custom file selected' : customName}
      </p>
    </div>
  );
}

type PatternLineProps = {
  label: string;
  children: ReactNode;
};

function PatternLine({ label, children }: PatternLineProps) {
  return (
    <div className='rounded-2xl border border-slate-800 bg-slate-950 px-4 py-3'>
      <p className='text-xs uppercase tracking-[0.2em] text-slate-500'>{label}</p>
      <p className='mt-1'>{children}</p>
    </div>
  );
}
