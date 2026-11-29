@echo off
setlocal
cd /d "%~dp0"

REM Native mode: PostgreSQL must already run on localhost:5432 (postgres/postgres).
REM Docker is NOT required. The optional Compose stack is documented in README.md.

where py >nul 2>nul
if errorlevel 1 (
    echo ERROR: Python 3.12 is required. Install it and ensure the Python Launcher is available.
    goto :failed
)

py -3.12 --version >nul 2>nul
if errorlevel 1 (
    echo ERROR: Python Launcher found but Python 3.12 is not registered.
    goto :failed
)

where node >nul 2>nul
if errorlevel 1 (
    echo ERROR: Node.js is required for the frontend. Install Node 22 LTS and re-run.
    goto :failed
)

if not exist "backend\.venv\Scripts\python.exe" (
    echo Creating backend Python 3.12 environment...
    py -3.12 -m venv backend\.venv
    if errorlevel 1 goto :venv_failed
)

echo Installing/verifying backend requirements...
call "backend\.venv\Scripts\python.exe" -m pip install -r backend\requirements.txt
if errorlevel 1 goto :requirements_failed

echo Checking PostgreSQL at localhost:5432 (postgres/postgres, database crm_teamzlab)...
call "backend\.venv\Scripts\python.exe" -c "import psycopg; psycopg.connect('postgresql://postgres:postgres@localhost:5432/postgres', connect_timeout=5).close()"
if errorlevel 1 (
    echo ERROR: PostgreSQL is not reachable on localhost:5432 with postgres/postgres.
    echo        Start your PostgreSQL service, or adjust the credentials in this script.
    goto :failed
)

echo Ensuring the bikri_app role and crm_teamzlab database exist...
call "backend\.venv\Scripts\python.exe" -c "import psycopg; c = psycopg.connect('postgresql://postgres:postgres@localhost:5432/postgres', autocommit=True); cur = c.cursor(); cur.execute(\"DO \$\$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'bikri_app') THEN CREATE ROLE bikri_app LOGIN NOBYPASSRLS PASSWORD 'app'; END IF; END \$\$\"); cur.execute(\"SELECT 1 FROM pg_database WHERE datname = 'crm_teamzlab'\"); cur.fetchall() or cur.execute('CREATE DATABASE crm_teamzlab'); c.close()"
if errorlevel 1 goto :db_failed

if not exist "backend\.env" (
    echo Writing backend\.env with local development settings...
    (
        echo DATABASE_URL=postgresql+psycopg://bikri_test_admin:app@localhost:5432/crm_teamzlab
        echo APP_DATABASE_URL=postgresql+psycopg://bikri_app:app@localhost:5432/crm_teamzlab
        echo TEST_DATABASE_URL=postgresql+psycopg://bikri_test_admin:app@localhost:5432/crm_teamzlab
        echo TEST_APP_DATABASE_URL=postgresql+psycopg://bikri_app:app@localhost:5432/crm_teamzlab
        echo JWT_SECRET=local-dev-secret
    ) > "backend\.env"
)

echo Applying database migrations...
pushd backend
call ".venv\Scripts\python.exe" -m alembic upgrade head
if errorlevel 1 goto :migration_failed
popd

echo Starting the API (uvicorn, port 8000) in a new window...
start "Bikri API" cmd /k "cd /d %~dp0backend && .venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000"

echo Installing frontend dependencies if needed, then starting the web dev server (port 3000)...
if not exist "frontend\node_modules" (
    pushd frontend
    call npm install
    if errorlevel 1 goto :npm_failed
    popd
)
start "Bikri Web" cmd /k "cd /d %~dp0frontend && npm run dev"

echo Waiting for the app to respond...
set "APP_READY="
for /L %%I in (1,1,90) do (
    curl.exe -fsS http://localhost:8000/healthz -o nul >nul 2>&1
    if not errorlevel 1 (
        set "APP_READY=1"
        goto :app_ready
    )
    timeout /t 2 /nobreak >nul
)

:app_ready
if not defined APP_READY (
    echo ERROR: The API did not respond in time. Check the Bikri API window for errors.
    goto :failed
)

echo.
echo Bikri is running (native mode, no Docker):
echo   App:      http://localhost:3000
echo   API docs: http://localhost:8000/docs
echo   Health:   http://localhost:8000/healthz
echo   Database: localhost:5432/crm_teamzlab (your local PostgreSQL)
echo.
echo Close the "Bikri API" and "Bikri Web" windows to stop the services.
start "" "http://localhost:3000"
pause
exit /b 0

:venv_failed
echo ERROR: Could not create the Python 3.12 virtual environment.
goto :failed

:requirements_failed
echo ERROR: Backend requirements could not be installed.
goto :failed

:db_failed
echo ERROR: Could not ensure the bikri_app role / crm_teamzlab database on the local PostgreSQL.
goto :failed

:migration_failed
popd
echo ERROR: Database migrations failed. Fix the error above, then run this file again.
goto :failed

:npm_failed
popd
echo ERROR: Frontend npm install failed. Check the error above, then run this file again.
goto :failed

:failed
echo.
pause
exit /b 1
