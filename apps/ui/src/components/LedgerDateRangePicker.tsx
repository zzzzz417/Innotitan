import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { TbCalendar, TbChevronDown, TbChevronLeft, TbChevronRight } from 'react-icons/tb';
import { getStoredLocale, t } from '../i18n';
import { Button, IconButton } from './ui';

interface LedgerDateRangePickerProps {
  startDate: string;
  endDate: string;
  onStartDateChange: (value: string) => void;
  onEndDateChange: (value: string) => void;
  onRangeApply: (startDate: string, endDate: string) => void;
  onOpenChange?: (isOpen: boolean) => void;
}

type SelectionPhase = 'start' | 'end';

function formatDateValue(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseDateValue(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime()) || formatDateValue(parsed) !== value) return null;
  return parsed;
}

function monthStart(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), 1);
}

function addMonths(value: Date, amount: number): Date {
  return new Date(value.getFullYear(), value.getMonth() + amount, 1);
}

function addDays(value: Date, amount: number): Date {
  const next = new Date(value);
  next.setDate(next.getDate() + amount);
  return next;
}

function monthDays(value: Date): Array<Date | null> {
  const first = monthStart(value);
  const mondayFirstOffset = (first.getDay() + 6) % 7;
  const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return Array.from({ length: 42 }, (_, index) => {
    const day = index - mondayFirstOffset + 1;
    return day < 1 || day > count ? null : new Date(first.getFullYear(), first.getMonth(), day);
  });
}

function orderedRange(startDate: string, endDate: string): [string, string] {
  return startDate <= endDate ? [startDate, endDate] : [endDate, startDate];
}

export function LedgerDateRangePicker({
  startDate,
  endDate,
  onStartDateChange,
  onEndDateChange,
  onRangeApply,
  onOpenChange,
}: LedgerDateRangePickerProps) {
  const locale = getStoredLocale();
  const popoverId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties>({});
  const [visibleMonth, setVisibleMonth] = useState(() =>
    monthStart(parseDateValue(startDate) ?? new Date())
  );
  const [draftStartDate, setDraftStartDate] = useState(startDate);
  const [draftEndDate, setDraftEndDate] = useState(endDate);
  const [selectionPhase, setSelectionPhase] = useState<SelectionPhase>('start');
  const today = useMemo(() => new Date(), []);
  const todayValue = formatDateValue(today);

  const weekdayLabels = useMemo(
    () =>
      locale === 'zh-CN'
        ? ['一', '二', '三', '四', '五', '六', '日']
        : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    [locale]
  );

  const monthFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long' }),
    [locale]
  );
  const accessibleDateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric' }),
    [locale]
  );

  const setOpen = (nextOpen: boolean) => {
    setIsOpen(nextOpen);
    onOpenChange?.(nextOpen);
  };

  const openPicker = () => {
    if (isOpen) return;
    const nextStart = parseDateValue(startDate);
    const nextEnd = parseDateValue(endDate);
    setDraftStartDate(nextStart ? formatDateValue(nextStart) : '');
    setDraftEndDate(nextEnd ? formatDateValue(nextEnd) : '');
    setVisibleMonth(monthStart(nextStart ?? nextEnd ?? today));
    setSelectionPhase('start');
    setOpen(true);
  };

  const closePicker = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) window.setTimeout(() => toggleRef.current?.focus(), 0);
  };

  useEffect(() => {
    if (!isOpen) return;
    const closeFromDocument = (restoreFocus = false) => {
      setIsOpen(false);
      onOpenChange?.(false);
      if (restoreFocus) window.setTimeout(() => toggleRef.current?.focus(), 0);
    };
    const handleOutsideInteraction = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) closeFromDocument();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeFromDocument(true);
    };
    document.addEventListener('pointerdown', handleOutsideInteraction);
    document.addEventListener('click', handleOutsideInteraction);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutsideInteraction);
      document.removeEventListener('click', handleOutsideInteraction);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onOpenChange]);

  useEffect(() => {
    if (!isOpen) return;
    const nextStart = parseDateValue(startDate);
    const nextEnd = parseDateValue(endDate);
    setDraftStartDate(nextStart ? formatDateValue(nextStart) : '');
    setDraftEndDate(nextEnd ? formatDateValue(nextEnd) : '');
  }, [endDate, isOpen, startDate]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const updatePosition = () => {
      const root = rootRef.current;
      const popover = popoverRef.current;
      if (!root || !popover) return;
      const rootRect = root.getBoundingClientRect();
      const viewportPadding = window.innerWidth <= 760 ? 12 : 16;
      const width = Math.min(
        window.innerWidth <= 760 ? 350 : 560,
        window.innerWidth - viewportPadding * 2
      );
      const height = popover.offsetHeight;
      const left = Math.min(
        Math.max(viewportPadding, rootRect.right - width),
        window.innerWidth - width - viewportPadding
      );
      const belowTop = rootRect.bottom + 8;
      const aboveTop = rootRect.top - height - 8;
      const top =
        belowTop + height <= window.innerHeight - viewportPadding
          ? belowTop
          : Math.max(viewportPadding, aboveTop);
      setPopoverStyle({ top, left, width });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [isOpen, visibleMonth]);

  const selectDay = (value: string) => {
    if (selectionPhase === 'start') {
      setDraftStartDate(value);
      setDraftEndDate('');
      setSelectionPhase('end');
      return;
    }
    if (!draftStartDate) {
      setDraftStartDate(value);
      setSelectionPhase('end');
      return;
    }
    const [nextStart, nextEnd] = orderedRange(draftStartDate, value);
    setDraftStartDate(nextStart);
    setDraftEndDate(nextEnd);
    setSelectionPhase('start');
  };

  const setQuickRange = (rangeStart: Date, rangeEnd: Date) => {
    const [nextStart, nextEnd] = orderedRange(
      formatDateValue(rangeStart),
      formatDateValue(rangeEnd)
    );
    setDraftStartDate(nextStart);
    setDraftEndDate(nextEnd);
    setVisibleMonth(monthStart(rangeStart));
    setSelectionPhase('start');
  };

  const applyRange = () => {
    if (!parseDateValue(draftStartDate) || !parseDateValue(draftEndDate)) return;
    const [nextStart, nextEnd] = orderedRange(draftStartDate, draftEndDate);
    onRangeApply(nextStart, nextEnd);
    closePicker();
  };

  const renderMonth = (month: Date) => (
    <section className="ledger-calendar-month" key={formatDateValue(month)}>
      <h4>{monthFormatter.format(month)}</h4>
      <div className="ledger-calendar-weekdays" aria-hidden>
        {weekdayLabels.map((weekday) => (
          <span key={weekday}>{weekday}</span>
        ))}
      </div>
      <div className="ledger-calendar-grid">
        {monthDays(month).map((date, index) => {
          if (!date) {
            return (
              <span className="ledger-calendar-empty-day" aria-hidden key={`empty-${index}`} />
            );
          }
          const value = formatDateValue(date);
          const isStart = value === draftStartDate;
          const isEnd = value === draftEndDate;
          const isInRange =
            Boolean(draftStartDate && draftEndDate) &&
            value > draftStartDate &&
            value < draftEndDate;
          const className = [
            'ledger-calendar-day',
            isStart ? 'is-range-start' : '',
            isEnd ? 'is-range-end' : '',
            isInRange ? 'is-in-range' : '',
            value === todayValue ? 'is-today' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={className}
              aria-label={t('account.calendarSelectDate', {
                date: accessibleDateFormatter.format(date),
              })}
              aria-pressed={isStart || isEnd}
              aria-current={value === todayValue ? 'date' : undefined}
              onClick={() => selectDay(value)}
              key={value}
            >
              {date.getDate()}
            </Button>
          );
        })}
      </div>
    </section>
  );

  return (
    <div className="ledger-date-picker" ref={rootRef}>
      <div
        className="ledger-date-range"
        role="group"
        aria-label={t('account.dateRange')}
        onClick={openPicker}
      >
        <TbCalendar size={16} aria-hidden />
        <div className="ledger-date-values">
          <input
            type="text"
            inputMode="numeric"
            maxLength={10}
            value={startDate}
            placeholder="YYYY-MM-DD"
            aria-label={t('account.startDate')}
            onFocus={openPicker}
            onChange={(event) => onStartDateChange(event.target.value)}
          />
          <span aria-hidden>—</span>
          <input
            type="text"
            inputMode="numeric"
            maxLength={10}
            value={endDate}
            placeholder="YYYY-MM-DD"
            aria-label={t('account.endDate')}
            onFocus={openPicker}
            onChange={(event) => onEndDateChange(event.target.value)}
          />
        </div>
        <IconButton
          ref={toggleRef}
          type="button"
          size="sm"
          className="ledger-date-toggle"
          aria-label={t('account.openDatePicker')}
          aria-expanded={isOpen}
          aria-controls={isOpen ? popoverId : undefined}
          onClick={(event) => {
            event.stopPropagation();
            if (isOpen) closePicker();
            else openPicker();
          }}
        >
          <TbChevronDown size={14} aria-hidden />
        </IconButton>
      </div>

      {isOpen ? (
        <div
          ref={popoverRef}
          className="ledger-date-picker-popover"
          id={popoverId}
          role="dialog"
          aria-modal="false"
          aria-label={t('account.calendarTitle')}
          style={popoverStyle}
        >
          <header className="ledger-date-picker-header">
            <div className="ledger-date-selection">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={selectionPhase === 'start' ? 'is-active' : ''}
                aria-pressed={selectionPhase === 'start'}
                onClick={() => setSelectionPhase('start')}
              >
                <span>{t('account.startDate')}</span>
                <strong>{draftStartDate || '—'}</strong>
              </Button>
              <span aria-hidden>→</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={selectionPhase === 'end' ? 'is-active' : ''}
                aria-pressed={selectionPhase === 'end'}
                onClick={() => setSelectionPhase('end')}
              >
                <span>{t('account.endDate')}</span>
                <strong>{draftEndDate || '—'}</strong>
              </Button>
            </div>
            <div className="ledger-calendar-navigation">
              <IconButton
                size="sm"
                aria-label={t('account.previousMonth')}
                onClick={() => setVisibleMonth((value) => addMonths(value, -1))}
              >
                <TbChevronLeft size={16} aria-hidden />
              </IconButton>
              <IconButton
                size="sm"
                aria-label={t('account.nextMonth')}
                onClick={() => setVisibleMonth((value) => addMonths(value, 1))}
              >
                <TbChevronRight size={16} aria-hidden />
              </IconButton>
            </div>
          </header>

          <div className="ledger-date-quick-ranges" aria-label={t('account.quickRanges')}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setQuickRange(addDays(today, -6), today)}
            >
              {t('account.lastSevenDays')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setQuickRange(addDays(today, -29), today)}
            >
              {t('account.lastThirtyDays')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setQuickRange(monthStart(today), today)}
            >
              {t('account.currentMonth')}
            </Button>
          </div>

          <div className="ledger-date-calendars">
            {renderMonth(visibleMonth)}
            {renderMonth(addMonths(visibleMonth, 1))}
          </div>

          <footer className="ledger-date-picker-footer">
            <p>
              {draftStartDate || '—'}
              <span aria-hidden> — </span>
              {draftEndDate || t('account.selectEndDate')}
            </p>
            <div>
              <Button size="sm" variant="ghost" type="button" onClick={() => closePicker()}>
                {t('common.cancel')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                type="button"
                disabled={!parseDateValue(draftStartDate) || !parseDateValue(draftEndDate)}
                onClick={applyRange}
              >
                {t('common.apply')}
              </Button>
            </div>
          </footer>
        </div>
      ) : null}
    </div>
  );
}
