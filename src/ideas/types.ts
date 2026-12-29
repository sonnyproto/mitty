export interface IdeaCard {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  color: string;
  mediaPath?: string | null;
}

export interface IdeaStroke {
  id: string;
  color: string;
  width: number;
  points: [number, number][];
}

export interface IdeaLink {
  id: string;
  from: string;
  to: string;
}

export interface IdeaBoard {
  id: string;
  name: string;
  cards: IdeaCard[];
  strokes: IdeaStroke[];
  links: IdeaLink[];
}

export interface IdeasView {
  revision: string;
  boards: IdeaBoard[];
}
