import { ValidationPipe } from '@nestjs/common';
import { UpdateProjectDto } from './project.dto';

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
const check = (body: object) => pipe.transform(body, { type: 'body', metatype: UpdateProjectDto });

// What the two edit forms send for a project that only has what is required: every other field is an empty string.
const empty = Object.fromEntries(['scope', 'endDate', 'appVersion', 'location', 'clientSpocName', 'clientSpocDesignation', 'clientSpocEmail', 'documentVersion',
  'toolsUsed', 'testingEnvironment', 'qaReviewerName', 'applicationDetails', 'testingType', 'loginSystemTypes', 'applicationNature', 'testingLimitation'].map((k) => [k, '']));

describe('saving a project edit', () => {
  it('accepts the fields left empty, from the Projects page and from the project page', async () => {
    await expect(check({ ...empty, name: 'n', clientName: 'c', complianceType: 'VAPT', startDate: '2026-01-05' })).resolves.toMatchObject({ endDate: '' });
    await expect(check({ ...empty, name: 'n', clientName: 'c', complianceType: 'VAPT', mobilePlatform: '', sha1: '', codeLocation: '', systemUsername: '',
      systemHostname: '', loc: '', externalInternal: '', networkActivityType: '', quarter: '', customFieldValues: {}, toolsUsedTable: [], aiFeatures: true })).resolves.toBeDefined();
  });

  it('still refuses an end date or e-mail address that is not one', async () => {
    await expect(check({ endDate: 'tomorrow' })).rejects.toThrow();
    await expect(check({ clientSpocEmail: 'not-an-address' })).rejects.toThrow();
  });
});
