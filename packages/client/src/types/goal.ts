/**
 * Goal Related Types
 *
 * The earnings goals, daily and weekly, and their per-period records. The
 * weekly goal has the daily goal's shape: its dates are a week's first day
 * (its Sunday) where the daily goal's are a day.
 */

import { z } from 'zod';

export interface DailyGoal {
  targetAmount: number;
  currency: string; // e.g., "USD"
  isEnabled: boolean;
  lastNotifiedPercent: number; // Tracks 0, 50, 75, 100, or >100 to prevent re-notifications for the same tier in the same period
  lastNotificationDate: string; // YYYY-MM-DD, the period's first day, to reset lastNotifiedPercent each period
  createdAt: string; // ISO date
  updatedAt: string; // ISO date
}

export interface DailyGoalAchievement {
  id: string; // Unique ID for the achievement record
  date: string; // YYYY-MM-DD, the period's first day (a week's Sunday)
  goalAmount: number;
  earnedAmount: number;
  currency: string;
  percentageAchieved: number; // e.g., 120 for 120%
  status: 'hit' | 'missed' | 'exceeded';
  difference: number; // Positive if exceeded/hit, negative if missed
  recordedAt: string; // ISO date
}

/** The weekly goal: the daily goal's shape, its dates a week's Sunday. */
export type WeeklyGoal = DailyGoal;
/** A week's record: its date is the week's Sunday. */
export type WeeklyGoalAchievement = DailyGoalAchievement;

// Zod validation schemas
export const DailyGoalSchema = z.object({
  targetAmount: z.number().min(0, 'Target amount must be non-negative'),
  currency: z.string().min(1, 'Currency is required').max(10, 'Currency code too long'),
  isEnabled: z.boolean(),
  lastNotifiedPercent: z.number().min(0).max(200), // Allow up to 200% for exceeded goals
  lastNotificationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format'),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const DailyGoalAchievementSchema = z.object({
  id: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format'),
  goalAmount: z.number().min(0),
  earnedAmount: z.number().min(0),
  currency: z.string().min(1).max(10),
  percentageAchieved: z.number().min(0),
  status: z.enum(['hit', 'missed', 'exceeded']),
  difference: z.number(),
  recordedAt: z.iso.datetime(),
});
