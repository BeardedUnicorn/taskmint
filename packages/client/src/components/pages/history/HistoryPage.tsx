/**
 * History Page
 *
 * Every tracked, added and imported entry in one place (it replaced the
 * separate Reports and Time Entries pages): filters with quick ranges, a
 * summary, charts, the sortable entries table with edit / delete / CSV, and
 * the daily goal's results over the range.
 */

import React, { useId, useState, useMemo } from 'react';
import {
  Box,
  Typography,
  Stack,
  Button,
  Pagination,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Paper,
} from '@mui/material';
import { Download as DownloadIcon, MoreTime as AddTimeIcon, History as HistoryIcon } from '@mui/icons-material';
import { TimeEntry } from '../../../types/timer';
import { Task } from '../../../types/task';
import { EditTimeEntryData } from '../../../types/form';
import { TimeEntriesTable, SortField, SortDirection, sortTimeEntries } from '../../ui/tables/TimeEntriesTable';
import {
  TimeEntriesFilters,
  TimeEntriesFiltersState,
  defaultFilters,
  applyTimeEntriesFilters,
  hydrateTimeEntriesFilters,
} from '../../ui/filters/TimeEntriesFilters';
import { useCsvExport } from '../../../hooks/useCsvExport';
import { csvFileName, exportableEntries, timeEntriesToCsv } from '../../../utils/csvExport';
import { EditTimeEntryDialog } from '../../ui/dialogs/EditTimeEntryDialog';
import { useLocalStorage } from '../../../hooks/useLocalStorage';
import { getEntryElapsedMs } from '../../../utils/timerHelpers';
import { findTaskFor } from '../../../utils/earnings';
import { DateRangePreset } from '../../../utils/dateRanges';
import { buildGoalHistory } from '../../../utils/goalHistory';
import { useDailyGoals, useWeeklyGoals } from '../../../hooks/useGoals';
import { GoalAchievementsTable } from '../../ui/tables/GoalAchievementsTable';
import { HistorySummary } from './HistorySummary';
import { HistoryCharts } from './HistoryCharts';
import { PageContainer, PageHeader } from '../../layout/PageLayout';
import { EmptyState } from '../../ui/display/EmptyState';
import { PHONE } from '../../../theme/media';

/** The range History opens on until you choose another. */
const DEFAULT_DATE_PRESET: DateRangePreset = 'last7';
const DEFAULT_FILTERS: TimeEntriesFiltersState = { ...defaultFilters, datePreset: DEFAULT_DATE_PRESET };

interface HistoryPageProps {
  timeEntries: TimeEntry[];
  tasks: Task[];
  onUpdateEntry: (data: EditTimeEntryData) => void;
  onDeleteEntry: (entryId: string) => void;
  /** Opens the Add Time dialog (time logged after the fact). */
  onAddTime: () => void;
  /** Open on all of this task's entries (from the Tasks page), then forget it. */
  focusTask: Task | null;
  onFocusApplied: () => void;
}

const ENTRIES_PER_PAGE_OPTIONS = [10, 25, 50, 100];

export function HistoryPage({
  timeEntries,
  tasks,
  onUpdateEntry,
  onDeleteEntry,
  onAddTime,
  focusTask,
  onFocusApplied,
}: HistoryPageProps) {
  // State management (the key predates History: Time Entries' saved filters carry over)
  const [storedFilters, setFilters] = useLocalStorage<TimeEntriesFiltersState>('timeEntriesFilters', DEFAULT_FILTERS);
  // Saved dates come back as text and saved tasks as stale copies
  const filters = useMemo(() => hydrateTimeEntriesFilters(storedFilters, tasks), [storedFilters, tasks]);
  const { exportCsv, isExporting } = useCsvExport();
  const perPageLabelId = useId();
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [sortField, setSortField] = useLocalStorage<SortField>('timeEntriesSortField', 'startTime');
  const [sortDirection, setSortDirection] = useLocalStorage<SortDirection>('timeEntriesSortDirection', 'desc');
  const [currentPage, setCurrentPage] = useState(1);
  const [entriesPerPage, setEntriesPerPage] = useLocalStorage('timeEntriesPerPage', 25);

  // Dialog states
  const [editingEntry, setEditingEntry] = useState<TimeEntry | null>(null);

  // Arriving from a task's "View all in History": that task, all time (once
  // per request, however often the page re-renders before it's cleared)
  const appliedFocusRef = React.useRef<Task | null>(null);
  React.useEffect(() => {
    if (!focusTask) {
      appliedFocusRef.current = null;
      return;
    }
    if (appliedFocusRef.current === focusTask) return;
    appliedFocusRef.current = focusTask;
    setFilters({
      ...defaultFilters,
      selectedTasks: [focusTask],
      datePreset: 'all',
      startDate: null,
      endDate: null,
    });
    onFocusApplied();
  }, [focusTask, setFilters, onFocusApplied]);

  // Filter, then sort the whole list, then paginate — sorting after the
  // slice would only order the visible page.
  const filteredEntries = useMemo(() => {
    return applyTimeEntriesFilters(timeEntries, filters);
  }, [timeEntries, filters]);

  const sortedEntries = useMemo(
    () => sortTimeEntries(filteredEntries, tasks, sortField, sortDirection),
    [filteredEntries, tasks, sortField, sortDirection]
  );

  // Pagination. Deleting the last entry of the last page leaves that page
  // empty: show the one before it.
  const totalPages = Math.ceil(sortedEntries.length / entriesPerPage);
  const page = Math.min(currentPage, Math.max(totalPages, 1));
  const startIndex = (page - 1) * entriesPerPage;
  const endIndex = startIndex + entriesPerPage;
  const paginatedEntries = sortedEntries.slice(startIndex, endIndex);

  // Back to the first page when the filters or the sort change
  React.useEffect(() => {
    setCurrentPage(1);
  }, [storedFilters, sortField, sortDirection]);

  // Event handlers
  const handleFiltersChange = (newFilters: TimeEntriesFiltersState) => {
    setFilters(newFilters);
  };

  const handleClearFilters = () => {
    setFilters(DEFAULT_FILTERS);
  };

  const handleSort = (field: SortField, direction: SortDirection) => {
    setSortField(field);
    setSortDirection(direction);
  };

  const handleEditEntry = (entry: TimeEntry) => {
    setEditingEntry(entry);
  };

  const handleSaveEdit = (data: EditTimeEntryData) => {
    // The session hook reports how the save went (success or the error)
    onUpdateEntry(data);
    setEditingEntry(null);
  };

  // Finished entries (a running timer has no end yet): the summary, charts and CSV
  const finishedEntries = useMemo(() => exportableEntries(filteredEntries), [filteredEntries]);

  // The goals' results over the range (all tasks), day by day and week by
  // week: each period's saved target, earnings recomputed from tracked time
  // so edits and imports count.
  const { achievements, currentGoal } = useDailyGoals();
  const weeklyGoals = useWeeklyGoals();
  const rangeStart = filters.startDate ? filters.startDate.format('YYYY-MM-DD') : '0000-01-01';
  const rangeEnd = filters.endDate ? filters.endDate.format('YYYY-MM-DD') : '9999-12-31';
  const goalHistory = useMemo(
    () =>
      buildGoalHistory({
        startDate: rangeStart,
        endDate: rangeEnd,
        timeEntries,
        tasks,
        records: achievements,
        currentGoal,
      }),
    [rangeStart, rangeEnd, timeEntries, tasks, achievements, currentGoal]
  );
  const weeklyGoalHistory = useMemo(
    () =>
      buildGoalHistory({
        period: 'week',
        startDate: rangeStart,
        endDate: rangeEnd,
        timeEntries,
        tasks,
        records: weeklyGoals.achievements,
        currentGoal: weeklyGoals.currentGoal,
      }),
    [rangeStart, rangeEnd, timeEntries, tasks, weeklyGoals.achievements, weeklyGoals.currentGoal]
  );
  const handleExport = () =>
    exportCsv(
      timeEntriesToCsv(finishedEntries, tasks),
      csvFileName(finishedEntries, filters.startDate, filters.endDate)
    );

  const handlePageChange = (_: React.ChangeEvent<unknown>, page: number) => {
    setCurrentPage(page);
  };

  const handleEntriesPerPageChange = (event: any) => {
    setEntriesPerPage(event.target.value);
    setCurrentPage(1);
  };

  return (
    <PageContainer>
      <PageHeader
        title="History"
        subtitle="Everything you've tracked, added and imported, with totals and charts"
        actions={
          <>
            <Button variant="contained" startIcon={<AddTimeIcon />} onClick={onAddTime}>
              Add time
            </Button>
            <Button
              variant="outlined"
              startIcon={<DownloadIcon />}
              onClick={handleExport}
              disabled={finishedEntries.length === 0 || isExporting}
            >
              Export CSV ({finishedEntries.length})
            </Button>
          </>
        }
      />

      {/* Filters */}
      <TimeEntriesFilters
        filters={filters}
        tasks={tasks}
        onFiltersChange={handleFiltersChange}
        onClearFilters={handleClearFilters}
        isExpanded={filtersExpanded}
        onToggleExpanded={() => setFiltersExpanded(!filtersExpanded)}
        defaultDatePreset={DEFAULT_DATE_PRESET}
      />

      <HistorySummary entries={finishedEntries} tasks={tasks} />
      <HistoryCharts entries={finishedEntries} tasks={tasks} />

      {filteredEntries.length === 0 ? (
        <EmptyState
          icon={<HistoryIcon />}
          title={timeEntries.length === 0 ? 'Nothing tracked yet' : 'No entries match'}
          description={
            timeEntries.length === 0
              ? 'Time you track, add or import shows up here.'
              : 'Try another date range, or clear the filters.'
          }
          action={
            timeEntries.length > 0 && (
              <Button variant="outlined" onClick={handleClearFilters}>
                Clear filters
              </Button>
            )
          }
        />
      ) : (
        <>
          {/* Results Summary */}
          <Stack direction="row" spacing={2} sx={{ justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
            <Typography variant="body2" color="text.secondary">
              {`Showing ${startIndex + 1}-${Math.min(endIndex, filteredEntries.length)} of ${filteredEntries.length} ${filteredEntries.length === 1 ? 'entry' : 'entries'}`}
              {filteredEntries.length !== timeEntries.length && <> (filtered from {timeEntries.length} total)</>}
            </Typography>

            <FormControl size="small" sx={{ minWidth: 104, flexShrink: 0 }}>
              <InputLabel id={perPageLabelId}>Per page</InputLabel>
              <Select
                labelId={perPageLabelId}
                value={entriesPerPage}
                label="Per page"
                onChange={handleEntriesPerPageChange}
              >
                {ENTRIES_PER_PAGE_OPTIONS.map(option => (
                  <MenuItem key={option} value={option}>
                    {option}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Stack>

          {/* Time Entries Table */}
          <TimeEntriesTable
            entries={paginatedEntries}
            tasks={tasks}
            onEdit={handleEditEntry}
            onDelete={onDeleteEntry}
            sortField={sortField}
            sortDirection={sortDirection}
            onSort={handleSort}
          />

          {/* Pagination */}
          {totalPages > 1 && (
            <Box sx={{ display: 'flex', justifyContent: 'center', mt: 3 }}>
              <Pagination
                count={totalPages}
                page={page}
                onChange={handlePageChange}
                color="primary"
                showFirstButton
                showLastButton
              />
            </Box>
          )}
        </>
      )}

      {/* Daily goal results over the range */}
      {(currentGoal?.isEnabled || goalHistory.length > 0) && (
        <Paper sx={{ p: 3, mt: 3, [PHONE]: { p: 2 } }}>
          <Typography variant="h6" gutterBottom sx={{ fontWeight: 600 }}>
            Daily goal
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
            How each day in the range did against its goal
          </Typography>
          <GoalAchievementsTable achievements={goalHistory} />
        </Paper>
      )}

      {/* Weekly goal results over the range */}
      {(weeklyGoals.currentGoal?.isEnabled || weeklyGoalHistory.length > 0) && (
        <Paper sx={{ p: 3, mt: 3, [PHONE]: { p: 2 } }}>
          <Typography variant="h6" gutterBottom sx={{ fontWeight: 600 }}>
            Weekly goal
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
            How each week in the range did against its goal
          </Typography>
          <GoalAchievementsTable achievements={weeklyGoalHistory} period="week" />
        </Paper>
      )}

      {/* Edit Dialog */}
      {editingEntry && (
        <EditTimeEntryDialog
          entry={{
            id: editingEntry.id,
            taskId: findTaskFor(editingEntry, tasks)?.id ?? editingEntry.taskId ?? '',
            durationMs: getEntryElapsedMs(editingEntry),
            startTime: editingEntry.startTime.toISOString(),
          }}
          onSave={handleSaveEdit}
          onClose={() => setEditingEntry(null)}
          tasks={tasks}
        />
      )}
    </PageContainer>
  );
}
