# UI end-to-end tests (Playwright + Chrome). Usage: python tests/e2e/ui.e2e.py [BASE_URL]
import sys, os, time
from playwright.sync_api import sync_playwright, expect
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8080'
FIX = os.path.join(os.path.dirname(__file__), '..', '..', 'postman', 'fixtures')
SHOTS = os.environ.get('SHOT_DIR', 'test-results')
results = []
def case(tc, name):
    def wrap(fn):
        def run(page):
            try:
                fn(page); results.append((tc, name, 'PASS', '')); print(f'✔ {tc} {name}')
            except Exception as e:
                results.append((tc, name, 'FAIL', str(e)[:200])); print(f'✖ {tc} {name}: {str(e)[:200]}')
        return run
    return wrap

@case('TC-UI-01', 'login with JWT, dashboard loads, API status shows online')
def t1(p):
    p.goto(BASE)
    expect(p.locator('#login-overlay')).to_be_visible(timeout=5000)  # JWT: login screen first
    p.fill('#login-username', os.environ.get('AUTH_USER', 'admin')); p.fill('#login-password', os.environ.get('AUTH_PASSWORD', 'admin123'))
    p.click('#login-form button[type=submit]')
    expect(p.locator('#login-overlay')).to_be_hidden(timeout=5000)
    expect(p.locator('#status-text')).to_have_text('API đang hoạt động', timeout=5000)
    expect(p.locator('#page-title')).to_have_text('Tổng quan')

@case('TC-UI-02', 'sidebar navigation switches views')
def t2(p):
    for view, title in [('cvs','Hồ sơ CV'),('jds','Mô tả công việc'),('analysis','Phân tích phù hợp'),('dashboard','Tổng quan')]:
        p.click(f'.nav-link[data-view-link="{view}"]'); expect(p.locator('#page-title')).to_have_text(title)

@case('TC-UI-03', 'client rejects unsupported CV extension (.txt)')
def t3(p):
    p.click('.nav-link[data-view-link="cvs"]'); p.click('[data-open-dialog="cv-dialog"]')
    p.set_input_files('#cv-file', files=[{'name':'cv.txt','mimeType':'text/plain','buffer':b'hello'}])
    expect(p.locator('#global-alert')).to_contain_text('không được hỗ trợ'); p.click('[data-close-dialog="cv-dialog"] >> nth=0')

@case('TC-UI-04', 'upload DOCX CV with an XSS name; name is shown escaped')
def t4(p):
    p.click('[data-open-dialog="cv-dialog"]')
    p.fill('#cv-name', '<img src=x onerror=window.__xss=1>UI CV')
    p.set_input_files('#cv-file', os.path.join(FIX, 'sample-cv.docx'))
    p.click('#cv-form button[type=submit]')
    expect(p.locator('#global-alert')).to_contain_text('Đã lưu', timeout=15000)
    expect(p.locator('#cv-list .record-title strong').first).to_contain_text('<img src=x')
    assert p.evaluate('window.__xss') is None, 'XSS payload executed'

@case('TC-UI-05', 'CV details expand and list extracted skills')
def t5(p):
    p.locator('[data-action="cv-details"]').first.click()
    expect(p.locator('.record-details').first).to_contain_text('Node.js')

@case('TC-UI-06', 'JD text below 20 characters is blocked on the client')
def t6(p):
    p.click('.nav-link[data-view-link="jds"]'); p.click('[data-open-dialog="jd-dialog"]')
    p.fill('#jd-title', 'UI Backend'); p.fill('#jd-content', 'too short')
    p.click('#jd-form button[type=submit]'); expect(p.locator('#global-alert')).to_contain_text('tối thiểu 20')

@case('TC-UI-07', 'save JD from pasted text; requirement count shown')
def t7(p):
    p.fill('#jd-content', open(os.path.join(FIX, 'sample-jd.txt'), encoding='utf-8').read())
    p.click('#jd-form button[type=submit]')
    expect(p.locator('#global-alert')).to_contain_text('yêu cầu được trích xuất', timeout=15000)

@case('TC-UI-08', 'run analysis: score ring, matched/missing columns, BE ↔ BE')
def t8(p):
    p.click('.nav-link[data-view-link="analysis"]')
    p.select_option('#analysis-cv', index=1); p.select_option('#analysis-jd', index=1)
    p.click('#analysis-form button[type=submit]')
    expect(p.locator('.score-number')).to_be_visible(timeout=15000)
    expect(p.locator('.score-role-alignment')).to_contain_text('BE ↔ BE')
    expect(p.locator('.missing-column')).to_contain_text('Kubernetes')
    expect(p.locator('#cv-processing-overlay')).to_be_hidden(timeout=5000)
    p.screenshot(path=os.path.join(SHOTS, 'ui-analysis-result.png'), full_page=True)

@case('TC-UI-09', '"Thêm đề xuất học tập" appends recommendation cards')
def t9(p):
    before = p.locator('.recommendation-card').count()
    p.click('[data-action="more-recommendations"]')
    expect(p.locator('#global-alert')).to_contain_text('Đã thêm', timeout=15000)
    assert p.locator('.recommendation-card').count() > before

@case('TC-UI-10', 'recent analysis appears on dashboard and reopens')
def t10(p):
    p.click('.nav-link[data-view-link="dashboard"]')
    row = p.locator('#recent-analyses .history-row').first; expect(row).to_be_visible(); row.click()
    expect(p.locator('#page-title')).to_have_text('Phân tích phù hợp'); expect(p.locator('.score-number')).to_be_visible()

@case('TC-UI-11', 'delete CV and JD after confirm dialog')
def t11(p):
    p.on('dialog', lambda d: d.accept())
    p.click('.nav-link[data-view-link="jds"]'); n = p.locator('#jd-list .record-card').count()
    p.locator('[data-action="delete-jd"]').first.click(); expect(p.locator('#global-alert')).to_contain_text('Đã xóa JD')
    assert p.locator('#jd-list .record-card').count() == n - 1
    p.click('.nav-link[data-view-link="cvs"]'); p.locator('[data-action="delete-cv"]').first.click()
    expect(p.locator('#global-alert')).to_contain_text('Đã xóa CV')

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    page = browser.new_page(viewport={'width': 1280, 'height': 900})
    for t in (t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11): t(page)
    browser.close()
passed = sum(1 for r in results if r[2] == 'PASS')
print(f'ℹ tests {len(results)}\nℹ pass {passed}\nℹ fail {len(results) - passed}')
sys.exit(0 if passed == len(results) else 1)
