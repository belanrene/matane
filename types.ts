
export enum Character {
  LAWYER = 'LAWYER',
  PLANNER = 'PLANNER',
  SYSTEM = 'SYSTEM',
}

export interface Message {
  id: number;
  character: Character;
  text: string;
}

export enum SimulationState {
  IDLE = 'IDLE',
  LAWYER_SPEAKING = 'LAWYER_SPEAKING',
  LISTENING = 'LISTENING',
  PROCESSING = 'PROCESSING',
  ENDED = 'ENDED',
}
