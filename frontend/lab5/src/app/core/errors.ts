import { HttpErrorResponse } from '@angular/common/http';
import { AppError } from './models';

const MESSAGES: Record<number, string> = {
  0: 'Сервер недоступен. Проверьте подключение и попробуйте позже',
  400: 'Некорректный запрос',
  401: 'Требуется авторизация',
  403: 'Недостаточно прав для этой операции',
  404: 'Запрашиваемые данные не найдены',
  409: 'Такая запись уже существует',
  413: 'Размер файла превышает ограничение сервера',
  415: 'Формат файла не поддерживается',
  422: 'Данные не прошли проверку',
  429: 'Слишком много запросов. Попробуйте чуть позже',
  500: 'Внутренняя ошибка сервера, попробуйте позже',
  502: 'Сервер недоступен, попробуйте позже',
  503: 'Сервер недоступен, попробуйте позже',
  504: 'Сервер недоступен или не ответил вовремя, попробуйте позже',
};

export function toPublicAppError(error: unknown): AppError {
  const status = error instanceof HttpErrorResponse ? error.status : -1;
  return {
    status,
    message: MESSAGES[status] ?? 'Не удалось выполнить операцию. Попробуйте ещё раз',
    details: {},
  };
}

export function toAppError(error: unknown): AppError {
  const fallback = toPublicAppError(error);
  if (!(error instanceof HttpErrorResponse)) {
    return fallback;
  }
  const body = typeof error.error === 'object' && error.error !== null ? error.error : {};
  const status = error.status;
  let message = fallback.message;
  if (typeof body.error === 'string' && status < 500) {
    message = body.error;
  }
  return { status, message, details: status < 500 ? body.details ?? {} : {} };
}

export function fullMessage(error: AppError): string {
  const lines = Object.entries(error.details).map(([field, text]) => `${field}: ${text}`);
  return [error.message, ...lines].join('\n');
}
