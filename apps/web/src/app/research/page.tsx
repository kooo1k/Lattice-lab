import type { StudyResult } from '@contracts';
import recording from '../../../public/recorded/01d9a8e942d856b14435d7380c4d8d1b560e859c87f7595739bf942f87b60bd5.json';
import index from '../../../public/recorded/index.json';
import { asFit } from './model';
import Workspace from './Workspace';

export const metadata = { title: 'Bitcoin & macro · Lattice Research' };

export default function ResearchPage() {
  return <Workspace initial={asFit(recording as unknown as StudyResult)} captured={index.snapshotAt} />;
}
