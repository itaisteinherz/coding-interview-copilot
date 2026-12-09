import type {ReviewError} from './types.js';

export const ERROR_TEXT: Record<ReviewError['kind'], [headline: string, action?: 'options' | 'retry']> = {
    'no-key': ['No API key set', 'options'],
    auth: ['API key rejected', 'options'],
    'bad-model': ['Model settings not accepted', 'options'],
    'rate-limit': ['Provider rate limit reached', 'retry'],
    network: ['Couldn\'t reach the provider', 'retry'],
    incomplete: ['The review was cut off', 'retry'],
    'bad-output': ['The model returned an unusable review', 'retry'],
    refusal: ['The model declined to review'],
    'too-large': ['Code too long to review'],
};

export const errorHeadline = (error: ReviewError) => (ERROR_TEXT[error.kind] ?? ['Review failed'])[0];
