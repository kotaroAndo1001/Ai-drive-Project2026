// run_records への SQL（すべてプレースホルダ。DES-RUN-023）
import { pool } from '../../../db';
import { LIST_LIMIT, RecordInput, RunRecord, RunRecordRow, toRunRecord } from './runService';

const COLUMNS = `id, to_char(run_date, 'YYYY-MM-DD') AS run_date, distance_km::text AS distance_km,
  duration_sec, memo, created_at, updated_at`;

export const RunModel = {
  async findLatest(): Promise<RunRecord[]> {
    const result = await pool.query<RunRecordRow>(
      `SELECT ${COLUMNS} FROM run_records ORDER BY run_date DESC, id DESC LIMIT $1`,
      [LIST_LIMIT]
    );
    return result.rows.map(toRunRecord);
  },

  async create(input: RecordInput): Promise<RunRecord> {
    const result = await pool.query<RunRecordRow>(
      `INSERT INTO run_records (run_date, distance_km, duration_sec, memo)
       VALUES ($1, $2, $3, $4)
       RETURNING ${COLUMNS}`,
      [input.runDate, input.distanceKm, input.durationSec, input.memo]
    );
    return toRunRecord(result.rows[0]);
  },

  /** 対象がなければ null */
  async update(id: number, input: RecordInput): Promise<RunRecord | null> {
    const result = await pool.query<RunRecordRow>(
      `UPDATE run_records
          SET run_date = $1, distance_km = $2, duration_sec = $3, memo = $4, updated_at = now()
        WHERE id = $5
        RETURNING ${COLUMNS}`,
      [input.runDate, input.distanceKm, input.durationSec, input.memo, id]
    );
    return result.rows[0] ? toRunRecord(result.rows[0]) : null;
  },

  /** 削除できたら true、対象がなければ false */
  async remove(id: number): Promise<boolean> {
    const result = await pool.query('DELETE FROM run_records WHERE id = $1 RETURNING id', [id]);
    return (result.rowCount ?? 0) > 0;
  },
};
