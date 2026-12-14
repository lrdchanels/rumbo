// View registry: order here is the order in the sidebar. The first 'main' view is the default route.

import { evolution } from './evolution';
import { fire } from './fire';
import { funds } from './funds';
import { movements } from './movements';
import { plan } from './plan';
import { settings } from './settings';
import { summary } from './summary';
import { tax } from './tax';
import type { View } from './types';

export const VIEWS: View[] = [summary, plan, fire, evolution, funds, movements, tax, settings];

export const DEFAULT_VIEW = VIEWS.find((v) => v.nav === 'main')?.id ?? VIEWS[0]!.id;

export const findView = (id: string): View | undefined => VIEWS.find((v) => v.id === id);
