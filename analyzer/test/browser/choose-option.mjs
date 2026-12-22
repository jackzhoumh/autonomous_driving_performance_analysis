/** Drive the public combobox in the release or the native control in a frozen baseline. */
export async function chooseOption(page, field, value, label) {
  if (await field.evaluate(el => el.tagName === 'SELECT')) {
    await field.selectOption(value);
    return;
  }
  await field.press('Enter');
  await page.getByRole('option', {name:label, exact:true}).click();
}

export function chooseLanguage(page, value, access = false) {
  return chooseOption(page,page.locator(access ? '#accessLanguage' : '#language'),value,value === 'en' ? 'English' : '中文');
}

export async function selectedLabel(page,field) {
  if (await field.evaluate(el=>el.tagName==='SELECT')) return field.evaluate(el=>el.selectedOptions[0]?.textContent);
  await field.press('Enter');
  const selected=page.locator('[role="option"][aria-selected="true"]:visible');
  const label=await selected.innerText();
  await field.press('Escape');
  return label;
}
