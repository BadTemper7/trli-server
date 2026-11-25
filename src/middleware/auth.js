import jwt from 'jsonwebtoken';
import ClientUser from '../models/ClientUser.js';
import {AppError,asyncHandler} from '../utils/http.js';
import {preferredClientToken,validateClientClaims} from '../utils/clientSession.js';

export const auth=asyncHandler(async(req,res,next)=>{
  const token=preferredClientToken(req);
  if(!token)throw new AppError('Client authentication required. Please sign in again.',401);
  let payload;
  try{payload=jwt.verify(token,process.env.JWT_SECRET)}
  catch{throw new AppError('Client session invalid or expired. Please sign in again.',401)}
  const user=await ClientUser.findById(payload.sub).populate('company');
  if(!user||!user.isActive||!validateClientClaims(payload,user))
    throw new AppError('Client session invalid or expired. Please sign in again.',401);
  req.user=user;
  next();
});
export const requireVerified=(req,res,next)=>req.user.company?.verificationStatus==='VERIFIED'?next():next(new AppError('Company verification is required.',403));
