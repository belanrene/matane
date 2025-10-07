
import React, { useState, useRef, useEffect, useCallback } from 'react';
import { GoogleGenAI, LiveSession, LiveServerMessage, Modality, Blob } from '@google/genai';
import { Character, Message, SimulationState } from './types';
import { LAWYER_QUESTIONS, SYSTEM_INSTRUCTION } from './constants';

// --- Helper Audio Functions ---
const encode = (bytes: Uint8Array): string => {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
};

const decode = (base64: string): Uint8Array => {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
};

const decodeAudioData = async (
  data: Uint8Array,
  ctx: AudioContext,
  sampleRate: number,
  numChannels: number,
): Promise<AudioBuffer> => {
  const dataInt16 = new Int16Array(data.buffer);
  const frameCount = dataInt16.length / numChannels;
  const buffer = ctx.createBuffer(numChannels, frameCount, sampleRate);

  for (let channel = 0; channel < numChannels; channel++) {
    const channelData = buffer.getChannelData(channel);
    for (let i = 0; i < frameCount; i++) {
      channelData[i] = dataInt16[i * numChannels + channel] / 32768.0;
    }
  }
  return buffer;
};

const createBlob = (data: Float32Array): Blob => {
  const l = data.length;
  const int16 = new Int16Array(l);
  for (let i = 0; i < l; i++) {
    int16[i] = data[i] * 32768;
  }
  return {
    data: encode(new Uint8Array(int16.buffer)),
    mimeType: 'audio/pcm;rate=16000',
  };
};

// --- SVG Icons (defined outside component for performance) ---
const GavelIcon: React.FC<{ className?: string }> = ({ className }) => (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className={className}>
        <path d="M3.375 4.5C2.339 4.5 1.5 5.34 1.5 6.375V17.625C1.5 18.66 2.34 19.5 3.375 19.5h17.25c1.035 0 1.875-.84 1.875-1.875V6.375C22.5 5.339 21.66 4.5 20.625 4.5H3.375Z" />
    </svg>
);

const MicIcon: React.FC<{ className?: string }> = ({ className }) => (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className={className}>
        <path d="M8.25 4.5a3.75 3.75 0 1 1 7.5 0v8.25a3.75 3.75 0 1 1-7.5 0V4.5Z" />
        <path d="M6 10.5a.75.75 0 0 1 .75.75v.75a4.5 4.5 0 0 0 9 0v-.75a.75.75 0 0 1 1.5 0v.75a6 6 0 1 1-12 0v-.75A.75.75 0 0 1 6 10.5Z" />
    </svg>
);

const StopIcon: React.FC<{ className?: string }> = ({ className }) => (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className={className}>
        <path fillRule="evenodd" d="M4.5 7.5a3 3 0 0 1 3-3h9a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-9a3 3 0 0 1-3-3v-9Z" clipRule="evenodd" />
    </svg>
);


// --- UI Components (defined outside App for performance) ---

interface CharacterDisplayProps {
    character: Character;
    isSpeaking: boolean;
}
const CharacterDisplay: React.FC<CharacterDisplayProps> = ({ character, isSpeaking }) => {
    const isLawyer = character === Character.LAWYER;
    const details = {
        name: isLawyer ? "Avocat de la Ville" : "Technicien(ne) en Urbanisme",
        title: isLawyer ? "Maître Dubois (IA)" : "Étudiant(e)",
        avatar: isLawyer ? "https://picsum.photos/seed/lawyer/128/128" : "https://picsum.photos/seed/student/128/128"
    };

    return (
        <div className={`flex flex-col items-center p-6 border-2 rounded-2xl transition-all duration-300 ${isSpeaking ? 'border-cyan-400 scale-105 shadow-2xl shadow-cyan-500/20' : 'border-gray-700'}`}>
            <img src={details.avatar} alt={details.name} className="w-24 h-24 rounded-full mb-4" />
            <h3 className="text-xl font-bold text-white">{details.name}</h3>
            <p className="text-sm text-cyan-300">{details.title}</p>
        </div>
    );
};


interface TranscriptViewProps {
    transcript: Message[];
}
const TranscriptView: React.FC<TranscriptViewProps> = ({ transcript }) => {
    const endOfTranscriptRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        endOfTranscriptRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [transcript]);

    const getCharacterStyle = (character: Character) => {
        switch (character) {
            case Character.LAWYER:
                return "bg-gray-800 text-left";
            case Character.PLANNER:
                return "bg-cyan-900/50 text-right";
            case Character.SYSTEM:
                return "bg-yellow-900/50 text-center text-yellow-300 italic";
            default:
                return "bg-gray-700";
        }
    };

    return (
        <div className="bg-gray-800/50 rounded-lg p-4 h-full overflow-y-auto flex flex-col space-y-4">
            {transcript.map((msg) => (
                <div key={msg.id} className={`p-3 rounded-lg max-w-[80%] whitespace-pre-wrap ${msg.character === Character.PLANNER ? 'self-end' : 'self-start'} ${getCharacterStyle(msg.character)}`}>
                    <p className="text-base">{msg.text}</p>
                </div>
            ))}
            <div ref={endOfTranscriptRef} />
        </div>
    );
};


// --- Main App Component ---

export default function App() {
    const [simulationState, setSimulationState] = useState<SimulationState>(SimulationState.IDLE);
    const [transcript, setTranscript] = useState<Message[]>([]);
    const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);

    const sessionRef = useRef<LiveSession | null>(null);
    const inputAudioContextRef = useRef<AudioContext | null>(null);
    const outputAudioContextRef = useRef<AudioContext | null>(null);
    const microphoneStreamRef = useRef<MediaStream | null>(null);
    const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);

    const inputTranscriptionRef = useRef('');
    const outputTranscriptionRef = useRef('');
    
    const nextStartTimeRef = useRef(0);
    const sourcesRef = useRef(new Set<AudioBufferSourceNode>());

    const addMessage = useCallback((character: Character, text: string) => {
        setTranscript(prev => [...prev, { id: prev.length, character, text }]);
    }, []);

    const startSession = useCallback(async () => {
        if (!process.env.API_KEY) {
            addMessage(Character.SYSTEM, "Erreur : La variable d'environnement API_KEY n'est pas définie.");
            setSimulationState(SimulationState.ENDED);
            return;
        }

        try {
            const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
            
            const sessionPromise = ai.live.connect({
                model: 'gemini-2.5-flash-native-audio-preview-09-2025',
                callbacks: {
                    onopen: () => {
                        microphoneStreamRef.current = null;
                        navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
                            microphoneStreamRef.current = stream;
                            if (!inputAudioContextRef.current) {
                                inputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
                            }
                            const source = inputAudioContextRef.current.createMediaStreamSource(stream);
                            scriptProcessorRef.current = inputAudioContextRef.current.createScriptProcessor(4096, 1, 1);
                            scriptProcessorRef.current.onaudioprocess = (event) => {
                                const inputData = event.inputBuffer.getChannelData(0);
                                const pcmBlob = createBlob(inputData);
                                sessionPromise.then(session => session.sendRealtimeInput({ media: pcmBlob }));
                            };
                            source.connect(scriptProcessorRef.current);
                            scriptProcessorRef.current.connect(inputAudioContextRef.current.destination);
                        }).catch(err => {
                             addMessage(Character.SYSTEM, `Accès au microphone refusé : ${err.message}`);
                             setSimulationState(SimulationState.ENDED);
                        });
                    },
                    onmessage: async (message: LiveServerMessage) => {
                        if (message.serverContent?.inputTranscription) {
                            inputTranscriptionRef.current += message.serverContent.inputTranscription.text;
                        }
                        if (message.serverContent?.outputTranscription) {
                            outputTranscriptionRef.current += message.serverContent.outputTranscription.text;
                        }

                        const base64Audio = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
                        if (base64Audio) {
                           if (!outputAudioContextRef.current) {
                                outputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
                            }
                            const outputAudioContext = outputAudioContextRef.current;
                            nextStartTimeRef.current = Math.max(
                                nextStartTimeRef.current,
                                outputAudioContext.currentTime,
                            );

                            const audioBuffer = await decodeAudioData(decode(base64Audio), outputAudioContext, 24000, 1);
                            const source = outputAudioContext.createBufferSource();
                            source.buffer = audioBuffer;
                            source.connect(outputAudioContext.destination);

                            source.addEventListener('ended', () => {
                                sourcesRef.current.delete(source);
                            });

                            source.start(nextStartTimeRef.current);
                            nextStartTimeRef.current += audioBuffer.duration;
                            sourcesRef.current.add(source);
                        }
                        
                        if (message.serverContent?.interrupted) {
                            for (const source of sourcesRef.current.values()) {
                                source.stop();
                                sourcesRef.current.delete(source);
                            }
                            nextStartTimeRef.current = 0;
                        }

                        if (message.serverContent?.turnComplete) {
                            if (inputTranscriptionRef.current) {
                                addMessage(Character.PLANNER, `(Vous) ${inputTranscriptionRef.current}`);
                            }
                            if (outputTranscriptionRef.current) {
                                addMessage(Character.LAWYER, outputTranscriptionRef.current);
                            }
                            inputTranscriptionRef.current = '';
                            outputTranscriptionRef.current = '';

                            if(currentQuestionIndex >= LAWYER_QUESTIONS.length - 2) {
                                setSimulationState(SimulationState.LAWYER_SPEAKING);
                            } else {
                               setCurrentQuestionIndex(prev => prev + 1);
                            }
                        }
                    },
                    onerror: (e: ErrorEvent) => {
                         addMessage(Character.SYSTEM, `Erreur de session : ${e.message}`);
                         setSimulationState(SimulationState.ENDED);
                    },
                    onclose: () => {
                         // Session closed
                    },
                },
                config: {
                    responseModalities: [Modality.AUDIO],
                    inputAudioTranscription: {},
                    outputAudioTranscription: {},
                    systemInstruction: SYSTEM_INSTRUCTION,
                    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } } },
                },
            });

            sessionRef.current = await sessionPromise;

        } catch (error) {
            console.error("Failed to start Gemini session:", error);
            addMessage(Character.SYSTEM, `Échec de l'initialisation de la session IA. Vérifiez la console pour plus de détails.`);
            setSimulationState(SimulationState.ENDED);
        }
    }, [addMessage, currentQuestionIndex]);


    const stopSimulation = useCallback(() => {
        sessionRef.current?.close();
        sessionRef.current = null;
        
        microphoneStreamRef.current?.getTracks().forEach(track => track.stop());
        microphoneStreamRef.current = null;
        
        if (scriptProcessorRef.current) {
            scriptProcessorRef.current.disconnect();
            scriptProcessorRef.current = null;
        }

        for (const source of sourcesRef.current.values()) {
            source.stop();
        }
        sourcesRef.current.clear();
        nextStartTimeRef.current = 0;

        inputAudioContextRef.current?.close().then(() => inputAudioContextRef.current = null);
        outputAudioContextRef.current?.close().then(() => outputAudioContextRef.current = null);
        
        setSimulationState(SimulationState.IDLE);
        setTranscript([]);
        setCurrentQuestionIndex(0);
    }, []);

    useEffect(() => {
        if (simulationState === SimulationState.LAWYER_SPEAKING) {
            if (currentQuestionIndex < LAWYER_QUESTIONS.length) {
                const question = LAWYER_QUESTIONS[currentQuestionIndex];
                setTimeout(() => {
                    addMessage(Character.LAWYER, question);
                    const isLastQuestion = currentQuestionIndex === LAWYER_QUESTIONS.length - 1;
                    if(isLastQuestion) {
                        setTimeout(() => setSimulationState(SimulationState.ENDED), 2000);
                    } else {
                        setSimulationState(SimulationState.LISTENING);
                    }
                }, 1500);
            } else {
                setSimulationState(SimulationState.ENDED);
            }
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [simulationState, currentQuestionIndex, addMessage]);


    useEffect(() => {
        if (currentQuestionIndex > 0 && currentQuestionIndex < LAWYER_QUESTIONS.length -1) {
             setSimulationState(SimulationState.LAWYER_SPEAKING);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentQuestionIndex]);
    
    const handleStart = () => {
        addMessage(Character.SYSTEM, "Démarrage de la simulation... Demande d'accès au microphone.");
        startSession();
        setSimulationState(SimulationState.LAWYER_SPEAKING);
    };

    const isSessionActive = simulationState !== SimulationState.IDLE && simulationState !== SimulationState.ENDED;

    const getStatusMessage = () => {
        switch (simulationState) {
            case SimulationState.LAWYER_SPEAKING:
                return "L'avocat pose une question...";
            case SimulationState.LISTENING:
                return "À votre tour. Veuillez parler dans le microphone.";
            case SimulationState.PROCESSING:
                return "L'IA traite la réponse...";
            case SimulationState.ENDED:
                return "Simulation terminée. Merci d'avoir participé.";
            case SimulationState.IDLE:
            default:
                return "Démarrez la simulation pour commencer.";
        }
    };

    return (
        <div className="min-h-screen bg-gray-900 text-white flex flex-col p-4 md:p-8">
            <header className="text-center mb-6">
                <h1 className="text-3xl md:text-4xl font-bold text-cyan-300">Simulateur de Cour</h1>
                <p className="text-lg text-gray-400">Déposition en Urbanisme</p>
            </header>

            <main className="flex-grow grid grid-cols-1 lg:grid-cols-4 gap-6 h-[calc(100vh-200px)]">
                <div className="lg:col-span-1 flex flex-col justify-center">
                    <CharacterDisplay character={Character.LAWYER} isSpeaking={simulationState === SimulationState.LAWYER_SPEAKING || simulationState === SimulationState.PROCESSING} />
                </div>
                <div className="lg:col-span-2 h-full">
                     <TranscriptView transcript={transcript} />
                </div>
                <div className="lg:col-span-1 flex flex-col justify-center">
                     <CharacterDisplay character={Character.PLANNER} isSpeaking={simulationState === SimulationState.LISTENING} />
                </div>
            </main>
            
            <footer className="mt-6 flex flex-col items-center justify-center space-y-4">
                <p className={`text-lg transition-opacity duration-300 ${isSessionActive ? 'opacity-100' : 'opacity-70'}`}>
                   {getStatusMessage()}
                </p>
                <div className="flex items-center space-x-4">
                    <button 
                        onClick={handleStart} 
                        disabled={isSessionActive}
                        className="px-8 py-3 bg-cyan-600 hover:bg-cyan-500 disabled:bg-gray-600 disabled:cursor-not-allowed text-white font-bold rounded-full transition-transform duration-200 ease-in-out disabled:transform-none hover:scale-105 flex items-center space-x-2"
                    >
                        <GavelIcon className="w-6 h-6" />
                        <span>Démarrer la simulation</span>
                    </button>
                    <button 
                        onClick={stopSimulation} 
                        disabled={!isSessionActive}
                        className="px-8 py-3 bg-red-700 hover:bg-red-600 disabled:bg-gray-600 disabled:cursor-not-allowed text-white font-bold rounded-full transition-transform duration-200 ease-in-out disabled:transform-none hover:scale-105 flex items-center space-x-2"
                    >
                        <StopIcon className="w-6 h-6" />
                        <span>Arrêter</span>
                    </button>
                    {simulationState === SimulationState.LISTENING && (
                        <div className="flex items-center space-x-2 text-green-400">
                             <MicIcon className="w-6 h-6 animate-pulse" />
                             <span>Écoute en cours...</span>
                        </div>
                    )}
                </div>
            </footer>
        </div>
    );
}
