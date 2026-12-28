import { backupModules, type BackupModule } from '../../../shared/backup';

export function backupFilename(selection: BackupModule[], now = new Date()) {
  const scope = selection.length === backupModules.length ? '' :
    backupModules.filter(kind => selection.includes(kind)).join('-') + '_';
  const digits = (...values: number[]) => values.map(value => String(value).padStart(2, '0')).join('');
  return 'sing-sub_' + scope + digits(now.getFullYear(), now.getMonth() + 1, now.getDate()) + '_' +
    digits(now.getHours(), now.getMinutes(), now.getSeconds()) + '.json';
}
