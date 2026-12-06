
import { AppError } from '../../server/ErrorHandler.js';

export class MeaningSearchUnavailableError extends AppError {
  constructor(message: string, readonly timedOut = false) {
    super(message, 503, 'MEANING_SEARCH_UNAVAILABLE');
    this.name = 'MeaningSearchUnavailableError';
  }
}
