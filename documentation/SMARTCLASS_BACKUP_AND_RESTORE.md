# NMITD Smart Class: backup and restore

Everything here uses free, built-in tools: SQL Server `BACKUP DATABASE` / `RESTORE` and PowerShell. No paid service is needed.

## What is backed up

| Item | Where it lives (default local setup) | How |
|---|---|---|
| Database `NMITDVideoMeetingDB` (users, chat, meetings, tasks, notes, timetables, bookings, all academic data) | SQL Server LocalDB `MSSQLLocalDB` | `BACKUP DATABASE ... WITH CHECKSUM`, then `RESTORE VERIFYONLY` |
| Chat attachments | `backend\src\NMITD.SmartClass.Api\bin\Release\data\chat` (or `Chat:StorageRoot`) | zip |
| Academic files (resource library, maintenance photos) | `...\bin\Release\data\academic` | zip |
| Meeting recordings | `recording\library` (or `Recording:StorageRoot`) | zip |

## Taking a backup

```powershell
cd D:\NMITD_PROJECT
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\backup\backup-smartclass.ps1
# options: -Server "HOST\INSTANCE"  -Destination "E:\Backups\SmartClass"  -KeepDays 30  -FileRoots "D:\a","D:\b"
```

Each run creates `backups\<yyyyMMdd-HHmmss>\` holding `NMITDVideoMeetingDB.bak`, one `files-<folder>.zip` for each folder that has files, and `manifest.json` (the size and SHA-256 of every file). Folders older than `-KeepDays` (default 14) are deleted.

**To run it daily**, use Windows Task Scheduler:

```
schtasks /Create /SC DAILY /ST 02:00 /TN "NMITD SmartClass backup" /TR "powershell -NoProfile -ExecutionPolicy Bypass -File D:\NMITD_PROJECT\scripts\backup\backup-smartclass.ps1"
```

**Keep a copy somewhere else**, such as another disk, another PC or a NAS. A backup on the same disk is lost if that disk fails.

## Restoring

1. Stop the API (close the window that runs `start-smartclass.ps1`, or stop the service).
2. Restore the database. From any SQL tool (sqlcmd or SSMS) connected to the server:

   ```sql
   USE master;
   ALTER DATABASE NMITDVideoMeetingDB SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
   RESTORE DATABASE NMITDVideoMeetingDB
       FROM DISK = N'D:\NMITD_PROJECT\backups\20261220-020000\NMITDVideoMeetingDB.bak'
       WITH REPLACE, CHECKSUM;
   ALTER DATABASE NMITDVideoMeetingDB SET MULTI_USER;
   ```

   To restore onto a different server, add a `MOVE` clause for each file. `RESTORE FILELISTONLY FROM DISK = N'...'` lists the logical file names.
3. Restore the files. Extract each `files-<folder>.zip` into its original folder (`chat`, `academic`, `library`), replacing what is there.
4. Start the API again. Sign in as an admin and open a chat with an attachment, a resource file and a timetable to check them.

## Testing restores

Once a month, restore the newest backup under a different database name, for example `NMITDVideoMeetingDB_restoretest` with `MOVE` to new file names. Check that the row counts look right, then drop it. A backup that has never been restored has not been proven to work.

## Rolling back the SmartClass schema (V038)

`database\rollback\V038__smartclass_academic.rollback.sql` removes the academic schema. **It deletes all academic data**, so take a backup first. It was dry-run on 20 Dec 2026 inside a transaction that was then rolled back: it ran without errors and no data changed. Read the header of the script before using it.
